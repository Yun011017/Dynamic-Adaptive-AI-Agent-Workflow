import unittest

from app.models import ExecutionAction
from app.services.publishing_audit import record_publish_failure, record_publish_success


class PublishingAuditTests(unittest.TestCase):
    def test_success_stores_external_id_and_timestamp(self):
        action = ExecutionAction(payload={"title": "Test post"})

        record_publish_success(action, "meta-post-123")

        self.assertEqual(action.payload["title"], "Test post")
        self.assertEqual(action.payload["publish_result"]["status"], "SUCCEEDED")
        self.assertEqual(action.payload["publish_result"]["external_id"], "meta-post-123")
        self.assertIn("published_at", action.payload["publish_result"])

    def test_failure_keeps_a_safe_expired_token_reason(self):
        action = ExecutionAction(payload={})

        record_publish_failure(
            action,
            RuntimeError("Error validating access token: Session has expired"),
        )

        result = action.payload["publish_result"]
        self.assertEqual(result["status"], "FAILED")
        self.assertIn("權杖", result["message"])
        self.assertIn("failed_at", result)


if __name__ == "__main__":
    unittest.main()


class PersonalCredentialFailureTests(unittest.TestCase):
    def test_worker_configuration_problems_have_specific_reasons(self):
        from app.agent_worker import agent_failure
        cases = [
            ("尚未設定個人服務設定：meta_access_token", "PERSONAL_SETTING_MISSING", "Instagram 帳號 ID"),
            ("個人帳號工作程序尚未啟用，已停止使用共用憑證", "PERSONAL_WORKER_DISABLED", "PERSONAL_ACCOUNTS_ENABLED"),
            ("個人設定加密尚未設定", "PERSONAL_SETTINGS_KEY_MISSING", "ACCOUNT_SETTINGS_ENCRYPTION_KEY"),
            ("無法讀取個人服務設定，請聯絡管理員", "PERSONAL_SETTINGS_UNREADABLE", "ACCOUNT_SETTINGS_ENCRYPTION_KEY"),
        ]
        for message, code, publish_hint in cases:
            with self.subTest(code=code):
                self.assertEqual(agent_failure(RuntimeError(message))[0], code)
                action = ExecutionAction(payload={})
                record_publish_failure(action, RuntimeError(message))
                self.assertIn(publish_hint, action.payload["publish_result"]["message"])
