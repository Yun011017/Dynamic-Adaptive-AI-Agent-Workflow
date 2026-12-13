"""Database-backed worker for bounded Agent runs.

Run with ``python -m app.agent_worker`` from ``backend/``. The worker claims
only PENDING records, so multiple workers can poll the same Neon database.
"""
import argparse
import json
import time
import httpx
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.exc import SQLAlchemyError

from .agent_runner import run_agent
from .content_drafts import create_content_draft
from .content_generator import generate_content_draft
from .form_sync import sync_once
from .config import settings
from .db import SessionLocal
from .models import AgentRun, AgentRunCheckpoint, Execution, ExternalEvent, FormResponse, Goal, Observation, Strategy, Workspace
from .schemas import ContentDraftGenerateRequest

import asyncio
from datetime import datetime, timezone
from sqlalchemy import select
from app.models import ExecutionAction, ApprovalRequest
from app.services.publisher_service import InstagramPublisherService
from app.services.publishing_audit import record_publish_failure, record_publish_success

def process_scheduled_publishing(db: Session) -> str | None:
    """檢查已核准且到達發布時間的 Action，由 worker 執行發布"""
    now = datetime.now(timezone.utc)
    
    # 只取出已完成審核、正式進入排程佇列的 action。
    actions = db.scalars(
        select(ExecutionAction)
        .where(
            ExecutionAction.status == "SCHEDULED",
            ExecutionAction.tool == "meta_api",
            ExecutionAction.operation == "instagram_publish"
        )
        .with_for_update(skip_locked=True)
    ).all()

    for action in actions:
        # 若有排程時間，檢查是否已到期
        scheduled_at_str = action.payload.get("scheduled_at")
        if scheduled_at_str:
            scheduled_at = datetime.fromisoformat(scheduled_at_str.replace("Z", "+00:00"))
            if scheduled_at > now:
                continue  # 時間未到

        # 取得最新對應的 approval
        approval = db.scalar(
            select(ApprovalRequest)
            .where(
                ApprovalRequest.workspace_id == action.workspace_id,
                ApprovalRequest.action_id == action.id,
                ApprovalRequest.draft_version == action.draft_version,
            )
            .order_by(ApprovalRequest.id.desc())
        )

        action.status = "EXECUTING"
        db.commit()

        try:
            # 呼叫受控發布
            external_id = asyncio.run(
                InstagramPublisherService.publish_action(db, action, approval)
            )
            record_publish_success(action, external_id)
            db.commit()
            return f"Action {action.id} published successfully as {external_id}"
        except Exception as exc:
            action.status = "FAILED"
            record_publish_failure(action, exc)
            db.commit()
            print(f"Action {action.id} publishing failed: {exc}")
            return f"Action {action.id} failed"

    return None

def claim_next_run(db: Session, run_id: str | None = None) -> AgentRun | None:
    """Claim a waiting or stale run, skipping another worker's row lock."""
    stale_before = datetime.now(timezone.utc) - timedelta(
        seconds=settings.agent_run_lease_seconds
    )
    conditions = [or_(
        AgentRun.status == "PENDING",
        (AgentRun.status == "RUNNING") & (AgentRun.started_at < stale_before),
    )]
    if run_id is not None:
        conditions.append(AgentRun.run_id == run_id)
    row = db.scalars(
        select(AgentRun)
        .where(*conditions)
        .order_by(AgentRun.created_at, AgentRun.id)
        .with_for_update(skip_locked=True)
        .limit(1)
    ).first()
    if row is None:
        return None
    row.status = "RUNNING"
    row.started_at = datetime.now(timezone.utc)
    row.attempts += 1
    row.next_retry_at = None
    db.commit()
    db.refresh(row)
    return row


def checkpoint(db: Session, row: AgentRun, phase: str, state_payload: dict) -> None:
    sequence = db.scalar(
        select(func.coalesce(func.max(AgentRunCheckpoint.sequence), 0) + 1).where(
            AgentRunCheckpoint.workspace_id == row.workspace_id,
            AgentRunCheckpoint.agent_run_id == row.id,
        )
    )
    db.add(AgentRunCheckpoint(
        workspace_id=row.workspace_id,
        agent_run_id=row.id,
        sequence=sequence,
        phase=phase,
        state_payload=state_payload,
    ))
    db.commit()


def load_strategy_context(db: Session, *, workspace_id: int, goal_id: int) -> tuple[list[dict], dict]:
    """Load source IDs and existing observations for the strategy snapshot."""
    from .form_sources import activity_source_ids
    source_ids = activity_source_ids(db, workspace_id, goal_id)
    form_sources = db.execute(
        select(FormResponse.id, FormResponse.external_event_id)
        .join(
            ExternalEvent,
            (ExternalEvent.id == FormResponse.external_event_id)
            & (ExternalEvent.workspace_id == FormResponse.workspace_id),
        )
        .where(
            FormResponse.workspace_id == workspace_id,
            FormResponse.source_id.in_(source_ids),
            ExternalEvent.event_type == "form_response",
        )
        .order_by(FormResponse.id),
    ).all()
    observations = db.scalars(
        select(Observation)
        .where(Observation.workspace_id == workspace_id, or_(
            Observation.strategy_id.in_(select(Strategy.id).where(
                Strategy.workspace_id == workspace_id, Strategy.goal_id == goal_id)),
            Observation.execution_id.in_(select(Execution.id).join(
                Strategy, (Strategy.id == Execution.strategy_id) & (Strategy.workspace_id == Execution.workspace_id)
            ).where(Execution.workspace_id == workspace_id, Strategy.goal_id == goal_id)),
        ))
        .order_by(Observation.observed_at.desc(), Observation.id.desc())
        .limit(200)
    ).all()
    observation_rows = [{
        "id": item.id,
        "external_event_id": item.external_event_id,
        "strategy_id": item.strategy_id,
        "execution_id": item.execution_id,
        "metric": item.metric,
        "value": float(item.value),
        "observed_at": item.observed_at.isoformat(),
        "attribution_status": item.attribution_status,
    } for item in observations]
    source_refs = {
        "form_response_ids": [row[0] for row in form_sources],
        "observation_ids": [item.id for item in observations],
        "external_event_ids": sorted({row[1] for row in form_sources} | {
            item.external_event_id for item in observations
        }),
    }
    return observation_rows, source_refs


def save_strategy(db: Session, row: AgentRun, recommendation: dict, source_refs: dict) -> Strategy:
    """Persist an immutable Strategy version for the Agent run's Goal."""
    if row.goal_id is None:
        raise ValueError("Agent run is missing goal_id")
    goal = db.scalar(
        select(Goal).where(
            Goal.workspace_id == row.workspace_id,
            Goal.id == row.goal_id,
        ).with_for_update()
    )
    if goal is None:
        raise ValueError("Goal does not exist in the requested workspace")
    current_version = db.scalar(
        select(func.coalesce(func.max(Strategy.version), 0)).where(
            Strategy.workspace_id == row.workspace_id,
            Strategy.goal_id == row.goal_id,
        )
    ) or 0
    strategy_fields = {
        key: recommendation.get(key)
        for key in ("target_audience", "content_direction", "channel", "expected_metrics", "reason")
    }
    signup_url = recommendation.get("constraints", {}).get("signup_url") if isinstance(recommendation.get("constraints"), dict) else None
    if signup_url:
        strategy_fields["signup_url"] = signup_url
    strategy_fields["data_source"] = source_refs
    if row.input_payload.get("job_type") == "EVALUATION_FOLLOWUP":
        strategy_fields["source_execution_id"] = row.input_payload["source_execution_id"]
        strategy_fields["source_strategy_id"] = row.input_payload["source_strategy_id"]
        strategy_fields["source_agent_run_id"] = row.run_id
    strategy = Strategy(
        workspace_id=row.workspace_id,
        goal_id=row.goal_id,
        version=current_version + 1,
        content=json.dumps(strategy_fields, ensure_ascii=False, sort_keys=True),
        rationale=(
            f"{recommendation.get('reason', '')}; "
            f"data_source={json.dumps(source_refs, ensure_ascii=False, sort_keys=True)}"
        ),
    )
    db.add(strategy)
    db.flush()
    return strategy


def refresh_form_data(workspace_id: int, goal_id: int) -> dict:
    """Sync in a separate transaction; failed imports roll back before cached reads."""
    attempted_at = datetime.now(timezone.utc).isoformat()
    try:
        counts = sync_once(workspace_id=workspace_id, goal_id=goal_id)
        return {"status": "succeeded", "attempted_at": attempted_at, **counts}
    except Exception:
        # Provider and database exceptions can contain URLs, answers or SQL parameters.
        return {
            "status": "failed", "attempted_at": attempted_at,
            "error_code": "FORM_SYNC_FAILED",
            "message": "表單同步失敗，改用資料庫已保存的回覆；若無舊資料則回報資料不足。",
        }


def create_generated_content_draft(db: Session, row: AgentRun) -> dict:
    """Create a DRAFT/SCHEDULED action from a persisted strategy without HTTP model work."""
    payload = row.input_payload
    request = ContentDraftGenerateRequest.model_validate(payload)
    strategy = db.scalar(
        select(Strategy).where(Strategy.id == payload["strategy_id"], Strategy.workspace_id == row.workspace_id)
    )
    if strategy is None:
        raise RuntimeError("Strategy is unavailable for this workspace")
    goal = db.scalar(
        select(Goal).where(Goal.id == strategy.goal_id, Goal.workspace_id == row.workspace_id)
    )
    if goal is None:
        raise RuntimeError("Goal is unavailable for this workspace")
    draft = generate_content_draft(
        goal=goal,
        strategy=strategy,
        provider=row.agent_provider,
        model_name=row.agent_model,
        content_format=request.content_format,
        scheduled_at=request.scheduled_at,
        schedule_requested=request.schedule_requested,
    )
    action, created = create_content_draft(db, strategy=strategy, data=draft)
    return {
        "job_type": "CONTENT_DRAFT",
        "strategy_id": strategy.id,
        "strategy_version": strategy.version,
        "content_draft_action_id": action.id,
        "content_draft_created": created,
        "content_draft": action.payload,
    }


def agent_failure(exc, _depth=0):
    """Return actionable diagnostics without provider messages or request contents."""
    if isinstance(exc, SQLAlchemyError):
        return 'AGENT_DATABASE_FAILED', 'Agent 無法讀寫資料庫，請檢查連線與 migration。'
    if isinstance(exc, TimeoutError) or 'timeout' in type(exc).__name__.lower():
        return 'AGENT_TIMEOUT', '模型請求逾時，請稍後重試。'
    status = getattr(exc, 'status_code', None) or getattr(exc, 'code', None)
    if status is None:
        status = getattr(getattr(exc, 'response', None), 'status_code', None)
    diagnostics = {
        400: ('AGENT_MODEL_REQUEST_INVALID', '模型拒絕請求格式，請檢查模型與工具呼叫設定。'),
        401: ('AGENT_PROVIDER_AUTH_FAILED', '模型 API 金鑰無效，請檢查 worker 的金鑰設定。'),
        403: ('AGENT_PROVIDER_FORBIDDEN', '模型存取被拒絕，請檢查 worker 的 API 金鑰與模型權限。'),
        404: ('AGENT_MODEL_NOT_FOUND', 'worker 無法存取指定模型，請確認模型名稱與權限。'),
        429: ('AGENT_PROVIDER_RATE_LIMITED', '模型請求受到速率或配額限制，請檢查用量與帳務後重試。'),
        500: ('AGENT_PROVIDER_UNAVAILABLE', '模型服務暫時發生錯誤，請稍後重試。'),
        502: ('AGENT_PROVIDER_UNAVAILABLE', '模型服務暫時無法使用，請稍後重試。'),
        503: ('AGENT_PROVIDER_UNAVAILABLE', '模型服務暫時無法使用，請稍後重試。'),
        504: ('AGENT_TIMEOUT', '模型請求逾時，請稍後重試。'),
    }
    try:
        if int(status) in diagnostics:
            return diagnostics[int(status)]
    except (ValueError, TypeError):
        pass
    if isinstance(exc, RuntimeError):
        message = str(exc)
        if message.startswith('尚未設定個人服務設定：'):
            return 'PERSONAL_SETTING_MISSING', '請先在個人服務設定中填入所需的 API 金鑰。'
        if message.startswith('個人帳號工作程序尚未啟用'):
            return 'PERSONAL_WORKER_DISABLED', '執行工作的 worker 尚未啟用個人帳號（PERSONAL_ACCOUNTS_ENABLED），請聯絡管理員。'
        if message == '個人設定加密尚未設定':
            return 'PERSONAL_SETTINGS_KEY_MISSING', '執行工作的 worker 尚未設定 ACCOUNT_SETTINGS_ENCRYPTION_KEY，請聯絡管理員。'
        if message.startswith('無法讀取個人服務設定'):
            return 'PERSONAL_SETTINGS_UNREADABLE', 'worker 無法解開個人金鑰，請確認 worker 與後端的 ACCOUNT_SETTINGS_ENCRYPTION_KEY 相同。'
        if message.endswith('_API_KEY is not configured for the worker'):
            return 'AGENT_PROVIDER_NOT_CONFIGURED', '執行工作的 worker 尚未設定模型 API 金鑰。'
        if message == 'Agent completed without reading the required form-summary tool':
            return 'AGENT_REQUIRED_TOOL_NOT_USED', '模型未讀取必要的表單摘要工具，請重試或更換模型。'
    cause = getattr(exc, '__cause__', None)
    if cause is not None and cause is not exc and _depth < 4:
        return agent_failure(cause, _depth + 1)
    return 'AGENT_RUN_FAILED', 'Agent run could not be completed'


def process_one_run(run_id: str | None = None) -> str | None:
    """Process one queued run, optionally by run_id, and return its run_id."""
    with SessionLocal() as db:
        row = claim_next_run(db, run_id=run_id)
        if row is None:
            return None
        payload = row.input_payload
        workspace_id, provider, model_name = row.workspace_id, row.agent_provider, row.agent_model
        checkpoint(db, row, "RUNNING", {"input": payload, "attempt": row.attempts})
        form_sync = None
        try:
            # A misconfigured worker must never process a personal job using
            # the server's shared API keys, even if the HTTP app is enabled.
            if not settings.personal_accounts_enabled:
                workspace_slug = db.scalar(select(Workspace.slug).where(Workspace.id == workspace_id))
                if isinstance(workspace_slug, str) and workspace_slug.startswith("user-"):
                    raise RuntimeError("個人帳號工作程序尚未啟用")
            if payload.get("job_type") == "IMAGE_GENERATION":
                from .image_generation import generate_image_for_run
                output = generate_image_for_run(db, row)
            elif payload.get("job_type") == "CONTENT_DRAFT":
                output = create_generated_content_draft(db, row)
                form_sync = None
            else:
                # The analysis job refreshes before reading its bounded Neon summary.
                goal_id = row.goal_id or payload.get("goal_id")
                if not isinstance(goal_id, int) or isinstance(goal_id, bool):
                    raise ValueError("Agent run goal_id is missing")
                if row.goal_id is not None and payload.get("goal_id") != row.goal_id:
                    raise ValueError("Agent run goal_id is inconsistent")
                form_sync = refresh_form_data(workspace_id, goal_id)
                observation_rows, source_refs = load_strategy_context(
                    db, workspace_id=workspace_id, goal_id=goal_id
                )
                output = run_agent(
                    workspace_id=workspace_id,
                    goal_id=goal_id,
                    goal=payload["goal"],
                    context=payload.get("context", ""),
                    constraints=payload.get("constraints", {}),
                    observations=observation_rows,
                    provider=provider,
                    model_name=model_name,
                )
                form_sync["fallback_used"] = (
                    form_sync["status"] == "failed" and output.get("form_summary", {}).get("response_count", 0) > 0
                )
                output["form_sync"] = form_sync
                if form_sync["status"] == "failed":
                    note = "表單同步失敗，本次沿用 Neon 已保存資料。" if form_sync["fallback_used"] else "表單同步失敗，資料庫沒有可用回覆，本次資料不足。"
                    output["reason"] = note + output.get("reason", "")
                row.goal_id = goal_id
                strategy = save_strategy(db, row, output, source_refs)
                output = {
                    **output,
                    "strategy_id": strategy.id,
                    "goal_id": goal_id,
                    "strategy_version": strategy.version,
                    "strategy": json.loads(strategy.content),
                    "data_source": source_refs,
                }
            row.output_payload = output
            row.status = "COMPLETED"
        except Exception as exc:
            db.rollback()
            row.status = "FAILED"
            if payload.get("job_type") == "IMAGE_GENERATION" and isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429:
                row.error_code = "IMAGE_QUOTA_EXCEEDED"
                row.error_message = "圖片生成額度或請求次數已達限制，請確認 Gemini 額度後再試。"
            else:
                row.error_code, row.error_message = agent_failure(exc)
        row.finished_at = datetime.now(timezone.utc)
        db.commit()
        checkpoint(db, row, row.status, {
            "error_code": row.error_code,
            "output_saved": row.output_payload is not None,
            "form_sync": form_sync,
        })
        return row.run_id


def main() -> None:
    parser = argparse.ArgumentParser(description="Process queued Agent runs.")
    parser.add_argument("--once", action="store_true", help="Process at most one run.")
    args = parser.parse_args()
    while True:
        with SessionLocal() as db:
            pub_result = process_scheduled_publishing(db)
            if pub_result:
                print(pub_result, flush=True)

        run_id = process_one_run()
        if run_id:
            print(f"Processed Agent run: {run_id}", flush=True)
        if args.once:
            return
        if run_id is None and pub_result is None:
            time.sleep(settings.agent_worker_poll_seconds)


if __name__ == "__main__":
    main()
