import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from cryptography.fernet import Fernet
from pydantic import SecretStr

from app.account_security import encrypt_workspace_secret
from app.workspace_credentials import instagram_credentials
from app.agent_runner import _secret_for


class WorkspaceCredentialsTests(unittest.TestCase):
    def test_shared_image_provider_follows_server_configuration(self):
        from app.workspace_credentials import model_preferences
        with patch("app.workspace_credentials.settings.personal_accounts_enabled", False), \
             patch("app.workspace_credentials.settings.image_generation_provider", "openai"), \
             patch("app.workspace_credentials.settings.image_generation_model", "gpt-image-example"):
            preferences = model_preferences(None, 1)
        self.assertEqual(preferences["image_provider"], "openai")
        self.assertEqual(preferences["image_model"], "gpt-image-example")

    def test_personal_credentials_are_loaded_for_the_workspace(self):
        key = Fernet.generate_key().decode()
        db = Mock()
        db.scalar.side_effect = ["user-test",
            SimpleNamespace(ciphertext=encrypt_workspace_secret(key, 3, "private-token")),
            SimpleNamespace(ciphertext=encrypt_workspace_secret(key, 3, "private-id"))]
        with patch("app.workspace_credentials.settings.personal_accounts_enabled", True), patch("app.workspace_credentials.settings.account_settings_encryption_key", SecretStr(key)):
            self.assertEqual(instagram_credentials(db, 3), ("private-token", "private-id"))

    def test_missing_personal_credentials_do_not_fall_back(self):
        key = Fernet.generate_key().decode()
        db = Mock()
        db.scalar.side_effect = ["user-test", None]
        with patch("app.workspace_credentials.settings.personal_accounts_enabled", True), patch("app.workspace_credentials.settings.account_settings_encryption_key", SecretStr(key)):
            with self.assertRaises(RuntimeError):
                instagram_credentials(db, 3)

    def test_legacy_workspace_keeps_shared_credentials(self):
        db = Mock()
        db.scalar.return_value = "development"
        with patch("app.workspace_credentials.settings.meta_access_token", SecretStr("legacy-token")), \
             patch("app.workspace_credentials.settings.meta_ig_user_id", "legacy-id"):
            self.assertEqual(instagram_credentials(db, 3), ("legacy-token", "legacy-id"))

    def test_disabled_personal_worker_never_uses_legacy_credentials(self):
        db = Mock()
        db.scalar.return_value = "user-private"
        with patch("app.workspace_credentials.settings.personal_accounts_enabled", False), \
             patch("app.workspace_credentials.settings.meta_access_token", SecretStr("shared-token")), \
             patch("app.workspace_credentials.settings.meta_ig_user_id", "shared-id"):
            with self.assertRaises(RuntimeError):
                instagram_credentials(db, 3)

    def test_personal_agent_uses_only_personal_provider_key(self):
        with patch("app.agent_runner.settings.personal_accounts_enabled", True), \
             patch("app.db.SessionLocal") as sessions, \
             patch("app.workspace_credentials.workspace_is_personal", return_value=True), \
             patch("app.workspace_credentials.personal_secret", return_value="personal-google") as secret:
            self.assertEqual(_secret_for("gemini", 42), "personal-google")
            secret.assert_called_once_with(sessions.return_value.__enter__.return_value, 42, "google_api_key")

    def test_personal_agent_missing_key_does_not_use_shared_key(self):
        with patch("app.agent_runner.settings.personal_accounts_enabled", True), \
             patch("app.agent_runner.settings.google_api_key", SecretStr("shared-key")), \
             patch("app.db.SessionLocal"), \
             patch("app.workspace_credentials.workspace_is_personal", return_value=True), \
             patch("app.workspace_credentials.personal_secret", side_effect=RuntimeError("missing")):
            with self.assertRaises(RuntimeError):
                _secret_for("gemini", 42)
