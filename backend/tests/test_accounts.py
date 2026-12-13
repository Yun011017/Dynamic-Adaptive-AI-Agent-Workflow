import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from cryptography.fernet import Fernet
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import BigInteger, create_engine
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.accounts import router
from app.config import settings
from app.db import get_db
from app.models import Account, AccountSession, Goal, Workspace, WorkspaceSecret
from app.main import scoped, workspace


@compiles(BigInteger, "sqlite")
def sqlite_bigint(element, compiler, **kwargs):
    return "INTEGER"


class AccountApiTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        for model in (Workspace, Account, AccountSession, WorkspaceSecret, Goal):
            model.__table__.create(self.engine)
        self.sessions = sessionmaker(bind=self.engine)
        app = FastAPI()
        app.include_router(router)
        @app.get("/test/goals/{goal_id}")
        def read_test_goal(goal_id: int, tenant: int = Depends(workspace), db = Depends(get_db)):
            return {"title": scoped(db, Goal, goal_id, tenant).title}
        def get_test_db():
            with self.sessions() as db:
                yield db
        app.dependency_overrides[get_db] = get_test_db
        self.client = TestClient(app)
        self.key_patch = patch.object(settings, "account_settings_encryption_key", SecretStr(Fernet.generate_key().decode()))
        self.key_patch.start()
        self.enabled_patch = patch.object(settings, "personal_accounts_enabled", True)
        self.enabled_patch.start()

    def tearDown(self):
        self.key_patch.stop()
        self.enabled_patch.stop()
        self.engine.dispose()

    def test_password_change_and_account_closure(self):
        credentials = {"username": "security.test", "password": "Original123"}
        result = self.client.post("/accounts/register", json=credentials)
        headers = {"Authorization": "Bearer " + result.json()["access_token"]}
        self.client.put("/accounts/me/settings/google_api_key", headers=headers, json={"value": "private"})
        self.assertEqual(self.client.post("/accounts/me/password", headers=headers, json={"current_password": "Wrong123", "new_password": "Changed123"}).status_code, 400)
        self.assertEqual(self.client.post("/accounts/me/password", headers=headers, json={"current_password": "Original123", "new_password": "Changed123"}).status_code, 204)
        self.assertEqual(self.client.get("/accounts/me", headers=headers).status_code, 401)
        self.assertEqual(self.client.post("/accounts/login", json=credentials).status_code, 401)
        credentials["password"] = "Changed123"
        headers = {"Authorization": "Bearer " + self.client.post("/accounts/login", json=credentials).json()["access_token"]}
        self.assertEqual(self.client.post("/accounts/me/close", headers=headers, json={"current_password": "Changed123", "confirmation": "錯誤"}).status_code, 422)
        self.assertEqual(self.client.post("/accounts/me/close", headers=headers, json={"current_password": "Changed123", "confirmation": "註銷帳號"}).status_code, 204)
        self.assertEqual(self.client.get("/accounts/me", headers=headers).status_code, 401)
        self.assertEqual(self.client.post("/accounts/login", json=credentials).status_code, 401)
        with self.sessions() as db:
            self.assertEqual(db.query(WorkspaceSecret).count(), 0)
            self.assertEqual(db.query(AccountSession).count(), 0)
            self.assertEqual(db.query(Workspace).one().status, "closed")

    def test_registration_requires_valid_encryption_key(self):
        credentials = {"username": "person.test", "password": "long test password"}
        for key in (None, SecretStr("invalid-key")):
            with self.subTest(key=key), patch.object(settings, "account_settings_encryption_key", key):
                self.assertEqual(self.client.post("/accounts/register", json=credentials).status_code, 503)
        with self.sessions() as db:
            self.assertEqual(db.query(Account).count(), 0)
            self.assertEqual(db.query(Workspace).count(), 0)

    def test_failed_logins_temporarily_lock_the_account(self):
        credentials = {"username": "person.locked", "password": "long test password"}
        self.assertEqual(self.client.post("/accounts/register", json=credentials).status_code, 201)
        wrong = {**credentials, "password": "wrong test password"}
        for _ in range(5):
            self.assertEqual(self.client.post("/accounts/login", json=wrong).status_code, 401)
        self.assertEqual(self.client.post("/accounts/login", json=credentials).status_code, 429)

    def test_expired_session_cannot_access_settings(self):
        credentials = {"username": "person.expired", "password": "long test password"}
        response = self.client.post("/accounts/register", json=credentials)
        self.assertEqual(response.status_code, 201)
        headers = {"Authorization": "Bearer " + response.json()["access_token"]}
        with self.sessions.begin() as db:
            db.query(AccountSession).one().expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        self.assertEqual(self.client.get("/accounts/me/settings", headers=headers).status_code, 401)

    def test_accounts_have_separate_settings_and_revocable_sessions(self):
        def register(username):
            result = self.client.post("/accounts/register", json={"username": username, "password": "long test password"})
            self.assertEqual(result.status_code, 201)
            return {"Authorization": "Bearer " + result.json()["access_token"]}
        first = register("person.one")
        second = register("person.two")
        self.assertNotEqual(self.client.get("/accounts/me", headers=first).json()["workspace_id"],
                            self.client.get("/accounts/me", headers=second).json()["workspace_id"])
        first_workspace = self.client.get("/accounts/me", headers=first).json()["workspace_id"]
        with self.sessions.begin() as db:
            db.add(Goal(id=1, workspace_id=first_workspace, title="private goal", status="active", kpi_definition={}, constraints={}))
        self.assertEqual(self.client.get("/test/goals/1", headers=first).status_code, 200)
        self.assertEqual(self.client.get("/test/goals/1", headers=second).status_code, 404)
        self.assertEqual(self.client.put("/accounts/me/settings/google_api_key", headers=first, json={"value": "private-key"}).status_code, 204)
        self.assertTrue(self.client.get("/accounts/me/settings", headers=first).json()["google_api_key"])
        self.assertFalse(self.client.get("/accounts/me/settings", headers=second).json()["google_api_key"])
        self.assertNotIn("private-key", self.client.get("/accounts/me/settings", headers=first).text)
        with self.sessions() as db:
            stored = db.query(WorkspaceSecret).one()
            self.assertNotIn("private-key", stored.ciphertext)
        self.assertEqual(self.client.put("/accounts/me/settings/google_api_key", headers=second, json={"value": "second-private-key"}).status_code, 204)
        self.assertEqual(self.client.delete("/accounts/me/settings/google_api_key", headers=second).status_code, 204)
        self.assertFalse(self.client.get("/accounts/me/settings", headers=second).json()["google_api_key"])
        self.assertTrue(self.client.get("/accounts/me/settings", headers=first).json()["google_api_key"])
        preferences = {"image_provider": "gemini", "agent_provider": "openai", "agent_model": "gpt-example", "form_provider": "gemini", "form_model": "gemini-example", "image_model": "image-example"}
        self.assertEqual(self.client.put("/accounts/me/preferences", headers=first, json=preferences).status_code, 200)
        self.assertEqual(self.client.get("/accounts/me/preferences", headers=first).json(), preferences)
        self.assertEqual(self.client.get("/accounts/me/preferences", headers=second).json()["agent_provider"], "gemini")
        self.assertEqual(self.client.post("/accounts/logout", headers=first).status_code, 204)
        self.assertEqual(self.client.get("/accounts/me", headers=first).status_code, 401)
        self.assertEqual(self.client.post("/accounts/login", json={"username": "person.one", "password": "wrong password"}).status_code, 401)
        login = self.client.post("/accounts/login", json={"username": "person.one", "password": "long test password"})
        self.assertEqual(login.status_code, 200)
        logged_in = {"Authorization": "Bearer " + login.json()["access_token"]}
        self.assertTrue(self.client.get("/accounts/me/settings", headers=logged_in).json()["google_api_key"])
