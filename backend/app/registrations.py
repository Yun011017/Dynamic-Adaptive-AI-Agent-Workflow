"""Activity-scoped registration roster, review hints and matching CSV export."""
import csv
import io
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import and_, cast, func, literal, or_, select
from sqlalchemy.dialects.postgresql import JSONB

from .models import Execution, ExternalEvent, FormResponse, FormSource, Goal, Strategy
from .form_sync import PROVIDER


class RegistrationFilters(BaseModel):
    q: str = Field(default='', max_length=100)
    source_id: str | None = Field(default=None, max_length=255)
    membership: Literal['all', 'member', 'non_member', 'unknown'] = 'all'
    attendance: Literal['all', 'yes', 'no', 'unknown'] = 'all'
    issue: Literal['all', 'ready', 'review', 'duplicate', 'missing', 'invalid'] = 'all'
    from_date: date | None = None
    to_date: date | None = None
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=25, ge=1, le=100)

    @model_validator(mode='after')
    def ordered_dates(self):
        if self.from_date and self.to_date and self.from_date > self.to_date:
            raise ValueError('開始日期不可晚於結束日期')
        if self.to_date == date.max:
            raise ValueError('結束日期超出支援範圍')
        return self


def activity_rows(workspace_id, goal_id):
    """Resolve registered sources first, with execution attribution for legacy rows.

    Windows run before keyword/pagination filters so duplicate flags remain stable.
    Unbound legacy responses cannot be assigned to an activity by guessing.
    """
    name_key = func.nullif(func.lower(func.regexp_replace(func.trim(FormResponse.respondent_name), r'\s+', '', 'g')), '')
    email_key = func.nullif(func.lower(func.trim(FormResponse.email)), '')
    missing = or_(name_key.is_(None), FormResponse.is_member.is_(None), FormResponse.submitted_at.is_(None))
    invalid = func.jsonb_array_length(func.coalesce(cast(FormResponse.normalization_errors, JSONB), cast(literal('[]'), JSONB))) > 0
    base = select(
        FormResponse.id, FormResponse.external_event_id, FormResponse.source_id,
        func.coalesce(FormSource.name, FormResponse.source_id).label('source_name'),
        FormResponse.respondent_name, FormResponse.email, FormResponse.is_member,
        FormResponse.will_attend, FormResponse.school, FormResponse.department_grade,
        FormResponse.activity_name, FormResponse.submitted_at, FormResponse.execution_id,
        missing.label('has_missing'), invalid.label('has_errors'),
        and_(email_key.is_not(None), func.count().over(partition_by=email_key) > 1).label('email_duplicate'),
        and_(name_key.is_not(None), func.count().over(partition_by=name_key) > 1).label('name_duplicate'),
    ).outerjoin(FormSource, and_(FormSource.workspace_id == FormResponse.workspace_id,
                                 FormSource.source_id == FormResponse.source_id)) \
     .outerjoin(Execution, and_(Execution.workspace_id == FormResponse.workspace_id, Execution.id == FormResponse.execution_id)) \
     .outerjoin(Strategy, and_(Strategy.workspace_id == Execution.workspace_id, Strategy.id == Execution.strategy_id)) \
     .join(ExternalEvent, and_(ExternalEvent.workspace_id == FormResponse.workspace_id,
                              ExternalEvent.id == FormResponse.external_event_id)) \
     .where(FormResponse.workspace_id == workspace_id,
            or_(FormSource.goal_id == goal_id, and_(FormSource.id.is_(None), Strategy.goal_id == goal_id)),
            ExternalEvent.provider == PROVIDER, ExternalEvent.event_type == 'form_response',
            ExternalEvent.source_account == FormResponse.source_id,
            ExternalEvent.source_version == 'content-sha256-v1').cte('activity_registrations')
    duplicate = or_(base.c.email_duplicate, base.c.name_duplicate)
    review = or_(duplicate, base.c.has_missing, base.c.has_errors, base.c.will_attend.is_(None))
    return select(base, duplicate.label('suspected_duplicate'), review.label('needs_review'),
                  and_(base.c.will_attend.is_(True), ~review).label('ready')).cte('annotated_registrations')


def registration_query(rows, filters):
    query = select(rows)
    keyword = filters.q.strip()
    if keyword:
        query = query.where(or_(*(column.icontains(keyword, autoescape=True) for column in (
            rows.c.respondent_name, rows.c.email, rows.c.school, rows.c.department_grade,
            rows.c.source_name, rows.c.activity_name))))
    if filters.source_id:
        query = query.where(rows.c.source_id == filters.source_id)
    for field, value, mapping in [
        (rows.c.is_member, filters.membership, {'member': True, 'non_member': False, 'unknown': None}),
        (rows.c.will_attend, filters.attendance, {'yes': True, 'no': False, 'unknown': None}),
    ]:
        if value != 'all':
            query = query.where(field.is_(mapping[value]))
    issues = dict(ready=rows.c.ready, review=and_(rows.c.will_attend.is_not(False), rows.c.needs_review),
                  duplicate=rows.c.suspected_duplicate, missing=rows.c.has_missing, invalid=rows.c.has_errors)
    if filters.issue != 'all':
        query = query.where(issues[filters.issue])
    local = ZoneInfo('Asia/Taipei')
    if filters.from_date:
        query = query.where(rows.c.submitted_at >= datetime.combine(filters.from_date, time.min, local).astimezone(timezone.utc))
    if filters.to_date:
        end = datetime.combine(filters.to_date, time.min, local).astimezone(timezone.utc) + timedelta(days=1)
        query = query.where(rows.c.submitted_at < end)
    return query


def serialize_registration(row):
    missing = []
    if not row['respondent_name'] or not row['respondent_name'].strip():
        missing.append('姓名')
    if row['is_member'] is None:
        missing.append('社員身分')
    if row['submitted_at'] is None:
        missing.append('填表時間')
    reasons = []
    if row['email_duplicate']:
        reasons.append('相同 Email')
    if row['name_duplicate']:
        reasons.append('相同姓名')
    fields = ('id', 'source_id', 'source_name', 'respondent_name', 'email', 'is_member', 'will_attend',
              'school', 'department_grade', 'activity_name', 'submitted_at', 'execution_id',
              'suspected_duplicate', 'has_errors', 'ready')
    result = {key: row[key] for key in fields}
    result.update(missing_fields=missing, duplicate_reasons=reasons,
                  review_status='not_attending' if row['will_attend'] is False else 'ready' if row['ready'] else 'review')
    return result


def require_activity(db, workspace_id, goal_id):
    if db.scalar(select(Goal.id).where(Goal.id == goal_id, Goal.workspace_id == workspace_id)) is None:
        raise HTTPException(404, '找不到活動')


def list_registrations(db, workspace_id, goal_id, filters, *, page=1, page_size=25):
    require_activity(db, workspace_id, goal_id)
    rows = activity_rows(workspace_id, goal_id)
    c = rows.c
    stats = db.execute(select(
        func.count().label('total'),
        func.count().filter(c.ready).label('ready'),
        func.count().filter(and_(c.will_attend.is_not(False), c.needs_review)).label('review'),
        func.count().filter(c.will_attend.is_(False)).label('not_attending'),
        func.count().filter(c.suspected_duplicate).label('duplicate'),
        func.count().filter(c.has_missing).label('missing'),
        func.count().filter(c.has_errors).label('invalid'),
        func.count().filter(c.is_member.is_(True)).label('members'),
        func.count().filter(c.is_member.is_(False)).label('non_members'),
        func.count().filter(c.is_member.is_(None)).label('membership_unknown'),
        func.count().filter(c.will_attend.is_(True)).label('attending'),
        func.count().filter(c.will_attend.is_(None)).label('attendance_unknown'),
    ).select_from(rows)).mappings().one()
    options = {row.source_id: dict(source_id=row.source_id, name=row.name, config_id=row.id, enabled=row.enabled)
               for row in db.scalars(select(FormSource).where(FormSource.workspace_id == workspace_id, FormSource.goal_id == goal_id))}
    for source_id, source_name in db.execute(select(c.source_id, c.source_name).distinct()):
        options.setdefault(source_id, dict(source_id=source_id, name=source_name, config_id=None, enabled=False))
    query = registration_query(rows, filters)
    count = db.scalar(select(func.count()).select_from(query.subquery()))
    items = db.execute(query.order_by(c.submitted_at.desc().nulls_last(), c.id.desc())
                       .offset((page - 1) * page_size).limit(page_size)).mappings().all()
    return dict(items=[serialize_registration(row) for row in items], total=count, page=page, page_size=page_size,
                summary=dict(stats), sources=sorted(options.values(), key=lambda source: source['name']))


def registration_detail(db, workspace_id, goal_id, registration_id):
    require_activity(db, workspace_id, goal_id)
    rows = activity_rows(workspace_id, goal_id)
    row = db.execute(select(rows).where(rows.c.id == registration_id)).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, '找不到報名紀錄')
    payload = db.scalar(select(ExternalEvent.raw_payload).where(ExternalEvent.workspace_id == workspace_id,
                                                               ExternalEvent.id == row['external_event_id']))
    answers = payload.get('answers', {}) if isinstance(payload, dict) else {}
    return dict(**serialize_registration(row), answers={key: value for key, value in answers.items()
        if isinstance(key, str) and type(value) in (str, int, float, bool, type(None))} if isinstance(answers, dict) else {})


def csv_safe(value):
    """Prevent spreadsheet formula execution while preserving the source database."""
    text = '' if value is None else str(value)
    if text.lstrip().startswith(('=', '+', '-', '@')) or text.startswith(('\t', '\r', '\n')):
        return "'" + text
    return text


def registration_csv(query):
    from .db import SessionLocal
    buffer = io.StringIO(newline='')
    writer = csv.writer(buffer)
    def line(values):
        buffer.seek(0)
        buffer.truncate(0)
        writer.writerow([csv_safe(value) for value in values])
        return buffer.getvalue()
    yield '\ufeff'
    yield line(['報名編號', '姓名', 'Email', '社員身分', '參加意願', '學校', '系級', '表單來源',
                '填表時間（台北）', '整理狀態', '疑似重複原因', '缺漏欄位', '資料格式異常'])
    labels = {True: '是', False: '否', None: '未知'}
    statuses = dict(ready='可用名單', review='待確認', not_attending='不參加')
    # Own the read session for the full stream; request dependencies may already be closed.
    with SessionLocal() as db:
        for row in db.execute(query.execution_options(yield_per=500)).mappings():
            item = serialize_registration(row)
            submitted = item['submitted_at']
            yield line([item['id'], item['respondent_name'], item['email'], labels[item['is_member']],
                        labels[item['will_attend']], item['school'], item['department_grade'], item['source_name'],
                        submitted.astimezone(ZoneInfo('Asia/Taipei')).isoformat() if submitted else '',
                        statuses[item['review_status']], '、'.join(item['duplicate_reasons']),
                        '、'.join(item['missing_fields']), '是' if item['has_errors'] else '否'])
