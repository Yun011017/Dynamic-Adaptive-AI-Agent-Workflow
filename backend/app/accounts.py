"""Account registration and revocable bearer sessions."""
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from sqlalchemy import select, delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .account_security import encrypt_workspace_secret, hash_password, new_session_token, session_token_digest, verify_password
from .config import settings
from .db import get_db
from .models import Account, AccountSession, Workspace, WorkspaceSecret

router = APIRouter(prefix="/accounts", tags=["accounts"])
bearer = HTTPBearer(auto_error=False)


class AccountCredentials(BaseModel):
    username: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=8, max_length=1024)


class SecretUpdate(BaseModel):
    value: str = Field(min_length=1, max_length=8192)


class PasswordChange(BaseModel):
    current_password: str = Field(min_length=8, max_length=1024)
    new_password: str = Field(min_length=8, max_length=1024)


class AccountClosure(BaseModel):
    current_password: str = Field(min_length=8, max_length=1024)
    confirmation: Literal["註銷帳號"]


def verify_sensitive_action(db: Session, account: Account, password: str):
    db.refresh(account, with_for_update=True)
    now = datetime.now(timezone.utc)
    locked = account.locked_until
    if locked and (locked.replace(tzinfo=timezone.utc) if locked.tzinfo is None else locked) > now:
        raise HTTPException(429, "嘗試次數過多，請稍後再試")
    if not verify_password(password, account.password_hash):
        account.failed_login_attempts += 1
        if account.failed_login_attempts >= 5:
            account.failed_login_attempts = 0
            account.locked_until = now + timedelta(minutes=15)
        db.commit()
        raise HTTPException(400, "目前密碼錯誤")
    account.failed_login_attempts = 0
    account.locked_until = None


class ModelPreferences(BaseModel):
    image_provider: Literal["gemini", "openai"] = "gemini"
    agent_provider: Literal["gemini", "openai", "claude"] = "gemini"
    agent_model: str = Field(default="gemini-3.5-flash-lite", min_length=1, max_length=120, pattern=r"^[A-Za-z0-9._/-]+$")
    form_provider: Literal["gemini", "openai", "claude"] = "gemini"
    form_model: str = Field(default="gemini-3.5-flash-lite", min_length=1, max_length=120, pattern=r"^[A-Za-z0-9._/-]+$")
    image_model: str = Field(default="gemini-3.1-flash-image", min_length=1, max_length=120, pattern=r"^[A-Za-z0-9._/-]+$")


ALLOWED_SECRETS = frozenset({"google_api_key", "openai_api_key", "anthropic_api_key", "meta_access_token", "meta_ig_user_id", "google_forms_factory_url", "google_forms_factory_secret"})


def current_account(credentials: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)) -> Account:
    if not credentials:
        raise HTTPException(401, "請先登入")
    account = db.scalar(select(Account).join(AccountSession, AccountSession.account_id == Account.id)
        .join(Workspace, Workspace.id == Account.workspace_id)
        .where(AccountSession.token_digest == session_token_digest(credentials.credentials),
               AccountSession.expires_at > datetime.now(timezone.utc), Workspace.status == "active"))
    if account is None:
        raise HTTPException(401, "登入已失效，請重新登入")
    return account


@router.get("/me")
def me(account: Account = Depends(current_account)):
    return {"username": account.username, "workspace_id": account.workspace_id}


@router.get("/me/preferences", response_model=ModelPreferences)
def get_preferences(account: Account = Depends(current_account)):
    return ModelPreferences(**(account.model_preferences or {}))


@router.get("/me/models")
def available_models(provider: Literal["gemini", "openai", "claude"], purpose: Literal["text", "image"] = "text", account: Account = Depends(current_account), db: Session = Depends(get_db)):
    from .workspace_credentials import personal_secret
    from .model_catalog import list_models
    try:
        key = personal_secret(db, account.workspace_id, {"gemini": "google_api_key", "openai": "openai_api_key", "claude": "anthropic_api_key"}[provider])
    except RuntimeError:
        raise HTTPException(400, "請先儲存此供應商的個人 API key") from None
    return {"models": list_models(provider, key, purpose)}


@router.put("/me/preferences", response_model=ModelPreferences)
def save_preferences(data: ModelPreferences, account: Account = Depends(current_account), db: Session = Depends(get_db)):
    account.model_preferences = data.model_dump()
    db.commit()
    return data


@router.get("/me/settings")
def list_settings(account: Account = Depends(current_account), db: Session = Depends(get_db)):
    names = set(db.scalars(select(WorkspaceSecret.name).where(WorkspaceSecret.workspace_id == account.workspace_id)).all())
    return {name: name in names for name in sorted(ALLOWED_SECRETS)}


@router.put("/me/settings/{name}", status_code=204)
def save_setting(name: str, data: SecretUpdate, account: Account = Depends(current_account), db: Session = Depends(get_db)):
    if name not in ALLOWED_SECRETS:
        raise HTTPException(404, "不支援此設定")
    if not settings.account_settings_encryption_key:
        raise HTTPException(503, "個人設定加密尚未設定")
    try:
        ciphertext = encrypt_workspace_secret(settings.account_settings_encryption_key.get_secret_value(), account.workspace_id, data.value.strip())
    except ValueError:
        raise HTTPException(503, "個人設定加密金鑰格式錯誤") from None
    if not data.value.strip():
        raise HTTPException(400, "設定不可為空")
    row = db.scalar(select(WorkspaceSecret).where(WorkspaceSecret.workspace_id == account.workspace_id, WorkspaceSecret.name == name))
    if row is None:
        db.add(WorkspaceSecret(workspace_id=account.workspace_id, name=name, ciphertext=ciphertext))
    else:
        row.ciphertext = ciphertext
    db.commit()


@router.delete("/me/settings/{name}", status_code=204)
def delete_setting(name: str, account: Account = Depends(current_account), db: Session = Depends(get_db)):
    if name not in ALLOWED_SECRETS:
        raise HTTPException(404, "不支援此設定")
    row = db.scalar(select(WorkspaceSecret).where(WorkspaceSecret.workspace_id == account.workspace_id, WorkspaceSecret.name == name))
    if row:
        db.delete(row)
        db.commit()


def normalized_username(username: str) -> str:
    value = username.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9_.-]{2,63}", value):
        raise HTTPException(400, "帳號須為 3 至 64 個英文字母、數字或 . _ -")
    return value


def create_session(db: Session, account: Account) -> str:
    token = new_session_token()
    db.add(AccountSession(account_id=account.id, token_digest=session_token_digest(token),
                          expires_at=datetime.now(timezone.utc) + timedelta(days=7)))
    return token


@router.post("/register", status_code=201)
def register(data: AccountCredentials, db: Session = Depends(get_db)):
    # Do not create accounts that cannot save their service credentials.
    if not settings.account_settings_encryption_key:
        raise HTTPException(503, "個人設定加密尚未設定")
    try:
        encrypt_workspace_secret(settings.account_settings_encryption_key.get_secret_value(), 1, "")
    except (ValueError, UnicodeError):
        raise HTTPException(503, "個人設定加密金鑰格式錯誤") from None
    username = normalized_username(data.username)
    workspace = Workspace(slug=f"user-{uuid.uuid4().hex}", name=username, status="active")
    try:
        db.add(workspace)
        db.flush()
        account = Account(username=username, password_hash=hash_password(data.password), workspace_id=workspace.id)
        db.add(account)
        db.flush()
        token = create_session(db, account)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "帳號已存在") from None
    return {"access_token": token, "token_type": "bearer", "username": username}


@router.post("/login")
def login(data: AccountCredentials, db: Session = Depends(get_db)):
    username = normalized_username(data.username)
    account = db.scalar(select(Account).join(Workspace, Workspace.id == Account.workspace_id)
                        .where(Account.username == username, Workspace.status == "active")
                        .with_for_update(of=Account))
    now = datetime.now(timezone.utc)
    if account is None:
        # Perform the same expensive hash for unknown users to reduce enumeration.
        verify_password(data.password, "pbkdf2_sha256$600000$" + "00" * 16 + "$" + "00" * 32)
        raise HTTPException(401, "帳號或密碼錯誤")
    locked_until = account.locked_until
    if locked_until and locked_until.tzinfo is None:
        locked_until = locked_until.replace(tzinfo=timezone.utc)
    if locked_until and locked_until > now:
        raise HTTPException(429, "嘗試次數過多，請稍後再試")
    if not verify_password(data.password, account.password_hash):
        account.failed_login_attempts += 1
        if account.failed_login_attempts >= 5:
            account.failed_login_attempts = 0
            account.locked_until = now + timedelta(minutes=15)
        db.commit()
        raise HTTPException(401, "帳號或密碼錯誤")
    account.failed_login_attempts = 0
    account.locked_until = None
    token = create_session(db, account)
    db.commit()
    return {"access_token": token, "token_type": "bearer", "username": account.username}


@router.post("/logout", status_code=204)
def logout(credentials: HTTPAuthorizationCredentials | None = Depends(bearer), db: Session = Depends(get_db)):
    if credentials:
        session = db.scalar(select(AccountSession).where(AccountSession.token_digest == session_token_digest(credentials.credentials)))
        if session:
            db.delete(session)
            db.commit()


@router.post("/me/password", status_code=204)
def change_password(data: PasswordChange, account: Account = Depends(current_account), db: Session = Depends(get_db)):
    verify_sensitive_action(db, account, data.current_password)
    if data.current_password == data.new_password:
        raise HTTPException(400, "新密碼須與目前密碼不同")
    account.password_hash = hash_password(data.new_password)
    db.execute(delete(AccountSession).where(AccountSession.account_id == account.id))
    db.commit()


@router.post("/me/close", status_code=204)
def close_account(data: AccountClosure, account: Account = Depends(current_account), db: Session = Depends(get_db)):
    verify_sensitive_action(db, account, data.current_password)
    workspace = db.scalar(select(Workspace).where(Workspace.id == account.workspace_id).with_for_update())
    workspace.status = "closed"
    account.password_hash = hash_password(new_session_token())
    account.model_preferences = {}
    db.execute(delete(WorkspaceSecret).where(WorkspaceSecret.workspace_id == account.workspace_id))
    db.execute(delete(AccountSession).where(AccountSession.account_id == account.id))
    db.commit()
