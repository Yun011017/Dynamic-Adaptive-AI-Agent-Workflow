"""Resolve personal credentials without falling back to shared accounts."""

from sqlalchemy import select

from .account_security import decrypt_workspace_secret
from .config import settings
from .models import Account, Workspace, WorkspaceSecret


def model_preferences(db, workspace_id: int) -> dict:
    """Get per-account model selections; legacy workspaces keep server settings."""
    if settings.personal_accounts_enabled and workspace_is_personal(db, workspace_id):
        account = db.scalar(select(Account).where(Account.workspace_id == workspace_id))
        if account is None:
            raise RuntimeError("找不到工作區所屬帳號")
        from .accounts import ModelPreferences
        return ModelPreferences(**(account.model_preferences or {})).model_dump()
    return {"agent_provider": settings.agent_provider, "agent_model": settings.agent_model,
            "form_provider": settings.form_llm_provider, "form_model": settings.form_llm_model,
            "image_provider": settings.image_generation_provider,
            "image_model": settings.image_generation_model}


def workspace_is_personal(db, workspace_id: int) -> bool:
    # Registration reserves this prefix for personal workspaces. Checking the
    # existing workspace table works even before the account migration runs.
    slug = db.scalar(select(Workspace.slug).where(Workspace.id == workspace_id))
    if not isinstance(slug, str):
        raise RuntimeError("工作區不存在")
    return slug.startswith("user-")


def personal_secret(db, workspace_id: int, name: str) -> str:
    """Return a secret for this workspace only, or fail closed."""
    if not settings.account_settings_encryption_key:
        raise RuntimeError("個人設定加密尚未設定")
    row = db.scalar(select(WorkspaceSecret).where(
        WorkspaceSecret.workspace_id == workspace_id,
        WorkspaceSecret.name == name,
    ))
    if row is None:
        raise RuntimeError(f"尚未設定個人服務設定：{name}")
    try:
        return decrypt_workspace_secret(
            settings.account_settings_encryption_key.get_secret_value(), workspace_id, row.ciphertext
        )
    except ValueError:
        raise RuntimeError("無法讀取個人服務設定，請聯絡管理員") from None


def instagram_credentials(db, workspace_id: int) -> tuple[str, str]:
    """Use shared settings only for the existing non-personal workspace."""
    if workspace_is_personal(db, workspace_id):
        if not settings.personal_accounts_enabled:
            raise RuntimeError("個人帳號工作程序尚未啟用，已停止使用共用憑證")
        return (personal_secret(db, workspace_id, "meta_access_token"),
                personal_secret(db, workspace_id, "meta_ig_user_id"))
    token = settings.meta_access_token.get_secret_value() if settings.meta_access_token else ""
    return token, settings.meta_ig_user_id
