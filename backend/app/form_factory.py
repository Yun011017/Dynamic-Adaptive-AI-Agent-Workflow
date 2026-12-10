"""Idempotent Google Apps Script form provisioning through a fixed server endpoint."""
import json
import re
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener
from urllib.error import URLError

from fastapi import HTTPException
from sqlalchemy import select

from .config import settings
from .form_sources import source_read
from .form_sync import GoogleRedirects, validate_url
from .models import FormSource, Goal, Strategy, Workspace
from .form_generator import FormSpec, generate_form_spec

FACTORY_ERRORS = {
    'FACTORY_AUTH_FAILED': 'Google 腳本金鑰不一致或未設定：請確認 Apps Script 的 FACTORY_SECRET 與後端 GOOGLE_FORMS_FACTORY_SECRET 完全相同。',
    'SPREADSHEET_NOT_CONFIGURED': 'Apps Script 未設定有效的 SPREADSHEET_ID；請填試算表 ID，不是完整網址或部署 ID。',
    'SPREADSHEET_ACCESS_FAILED': 'Apps Script 無法開啟試算表：請確認 SPREADSHEET_ID、部署帳號的編輯權限，並在編輯器執行 checkSetup 完成授權。',
    'INVALID_REQUEST': 'Google 腳本與後端的請求格式不相符，請更新兩端至最新版並重新部署。',
    'FACTORY_BUSY': 'Google 表單產生服務忙碌中，請稍後使用相同內容重試。',
    'REQUEST_CONFLICT': '此建立請求已使用另一個表單名稱，請重新開始建立。',
    'FORM_CREATE_FAILED': 'Google 無法建立表單：請確認 Forms 服務授權、帳號限制與配額；若腳本仍是舊版，請先更新部署以取得明確錯誤步驟。',
    'FORM_ACCESS_FAILED': '無法開啟先前建立的 Google 表單，請確認表單未刪除且部署帳號仍有存取權限。',
    'FORM_CONFIGURE_FAILED': 'Google 表單已建立，但設定題目失敗；請確認 Forms 授權後以相同內容重試。',
    'FORM_ITEMS_READ_FAILED': '無法讀取新表單題目，請在 Apps Script 執行記錄確認 Forms 服務錯誤或授權。',
    'FORM_NAME_QUESTION_FAILED': '設定「姓名」題目失敗，請查看 Apps Script 執行記錄，並以相同內容重試。',
    'FORM_MEMBER_QUESTION_FAILED': '設定「是否為社員」選項或必填設定失敗，請查看 Apps Script 執行記錄，並以相同內容重試。',
    'FORM_DESTINATION_READ_FAILED': '無法讀取表單的回覆試算表設定，請確認 Forms 授權後以相同內容重試。',
    'FORM_DESTINATION_FAILED': '表單已建立，但連結回覆試算表失敗；請確認部署帳號具有試算表編輯權限，再以相同內容重試。',
    'FORM_PUBLISH_FAILED': '表單已建立，但發布或開放回覆失敗；請確認 Google Workspace 的表單發布政策，再以相同內容重試。',
    'FORM_STATE_SAVE_FAILED': 'Google 無法保存表單建立紀錄，請檢查 Apps Script 指令碼屬性配額與執行紀錄。',
    'FORM_LINKS_FAILED': '無法取得表單連結，請以相同內容重試。',
    'FORM_SPEC_INVALID': 'Google 腳本收到無效的表單說明或題目，請更新前後端與 Apps Script 至同一版本。',
    'FORM_DESCRIPTION_FAILED': 'Google 無法設定表單說明，請以相同內容重試。',
    'FORM_EXTRA_QUESTION_FAILED': 'Google 無法設定 LLM 產生的題目，請以相同內容重試。',
}


def call_factory(payload, *, factory_url=None, factory_secret=None):
    url = (settings.google_forms_factory_url if factory_url is None else factory_url).strip()
    secret = settings.google_forms_factory_secret.get_secret_value() if factory_secret is None and settings.google_forms_factory_secret else (factory_secret or "")
    if not url or len(secret) < 32:
        raise HTTPException(503, '請先設定 Google 表單產生服務，詳見 backend/google_apps_script/README.md')
    validate_url(url)
    if urlsplit(url).query:
        raise HTTPException(503, 'Google 表單產生服務網址不可包含查詢參數')
    request = Request(url, data=json.dumps({**payload, 'secret': secret}).encode(),
                      headers={'Content-Type': 'application/json'})
    try:
        with build_opener(GoogleRedirects()).open(request, timeout=60) as response:
            raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError()
        result = json.loads(raw)
        if result.get('success') is not True:
            code = result.get('error')
            if isinstance(code, str) and code in FACTORY_ERRORS:
                raise HTTPException(502, FACTORY_ERRORS[code])
            raise ValueError()
        data = result['data']
        if not re.fullmatch(r'[A-Za-z0-9_-]{20,200}', data['spreadsheet_id']):
            raise ValueError()
        for key, prefix in [('form_url', '/forms/'), ('form_edit_url', '/forms/'),
                            ('spreadsheet_url', '/spreadsheets/')]:
            parsed = urlsplit(data[key])
            if (parsed.scheme != 'https' or parsed.netloc != 'docs.google.com'
                    or not parsed.path.startswith(prefix) or len(data[key]) > 2048):
                raise ValueError()
        token = data['read_token']
        if not isinstance(token, str) or not 32 <= len(token) <= 200:
            raise ValueError()
        metadata = {key: data[key] for key in ('form_url', 'form_edit_url', 'spreadsheet_url', 'spreadsheet_id')}
        if data.get('copy_source') in ('人工', 'ai'):
            metadata['copy_source'] = data['copy_source']  # Preserve existing generated forms.
        if 'form_spec' in payload:
            # A script deployed before dynamic questions would otherwise silently
            # create only the two fixed questions. Require the actual saved spec.
            if not data.get('form_spec'):
                raise HTTPException(502, 'Apps Script 尚未支援 LLM 題目，請更新 Code.gs 並部署新版本後重試。')
            metadata['form_spec'] = FormSpec.model_validate(data['form_spec']).model_dump()
        sync_url = url + '?' + urlencode({'source_id': payload['source_id'], 'token': token})
        return metadata, sync_url
    except (URLError, OSError, ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(502, 'Google 表單建立未確認成功，請確認腳本授權與試算表編輯權限後重試；相同請求會沿用原表單。') from None


def generate_form(db, workspace_id, data):
    source_id = f'generated-{workspace_id}-{data.request_id}'
    existing = db.scalar(select(FormSource).where(FormSource.workspace_id == workspace_id,
                                                  FormSource.source_id == source_id))
    if existing:
        if (existing.goal_id != data.goal_id or existing.name != data.name):
            raise HTTPException(409, '此建立請求已使用其他設定，請重新建立')
        return source_read(existing)
    goal = db.scalar(select(Goal).where(Goal.id == data.goal_id, Goal.workspace_id == workspace_id))
    if goal is None:
        raise HTTPException(404, '找不到活動')
    strategy_context = None
    if data.strategy_id is not None:
        strategy = db.scalar(select(Strategy).where(Strategy.id == data.strategy_id,
            Strategy.workspace_id == workspace_id, Strategy.goal_id == data.goal_id))
        if strategy is None:
            raise HTTPException(404, '找不到此活動的策略')
        strategy_context = dict(content=strategy.content, rationale=strategy.rationale)
    goal_context = dict(title=goal.title, description=goal.description, constraints=goal.constraints)
    db.rollback()  # Do not hold a database transaction while creating the Google Form.
    if settings.personal_accounts_enabled:
        from .workspace_credentials import model_preferences, personal_secret, workspace_is_personal
        if workspace_is_personal(db, workspace_id):
            try:
                factory_url = personal_secret(db, workspace_id, "google_forms_factory_url")
                factory_secret = personal_secret(db, workspace_id, "google_forms_factory_secret")
            except RuntimeError:
                raise HTTPException(503, "請先在個人服務設定中填入 Google 表單服務網址與金鑰。") from None
            selected_models = model_preferences(db, workspace_id)
            db.rollback()
            form_spec = generate_form_spec(name=data.name, goal=goal_context, strategy=strategy_context, workspace_id=workspace_id, provider=selected_models["form_provider"], model_name=selected_models["form_model"])
            metadata, sync_url = call_factory(dict(source_id=source_id, name=data.name, form_spec=form_spec), factory_url=factory_url, factory_secret=factory_secret)
        else:
            form_spec = generate_form_spec(name=data.name, goal=goal_context, strategy=strategy_context)
            metadata, sync_url = call_factory(dict(source_id=source_id, name=data.name, form_spec=form_spec))
    else:
        form_spec = generate_form_spec(name=data.name, goal=goal_context, strategy=strategy_context)
        metadata, sync_url = call_factory(dict(source_id=source_id, name=data.name, form_spec=form_spec))
    db.scalar(select(Workspace.id).where(Workspace.id == workspace_id).with_for_update())
    existing = db.scalar(select(FormSource).where(FormSource.workspace_id == workspace_id,
                                                  FormSource.source_id == source_id))
    if existing:
        return source_read(existing)
    row = FormSource(workspace_id=workspace_id, goal_id=data.goal_id, source_id=source_id,
                     name=data.name, timezone='Asia/Taipei', apps_script_url=sync_url,
                     generated_form=metadata, enabled=True)
    db.add(row)
    db.flush()
    return source_read(row)
