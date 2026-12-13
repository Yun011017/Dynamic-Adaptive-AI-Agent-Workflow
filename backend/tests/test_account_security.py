import unittest

from cryptography.fernet import Fernet

from app.account_security import (
    decrypt_workspace_secret,
    encrypt_workspace_secret,
    hash_password,
    new_session_token,
    session_token_digest,
    verify_password,
)


class AccountSecurityTests(unittest.TestCase):
    def test_passwords_are_salted_and_verified(self):
        password = "a sufficiently long password"
        first, second = hash_password(password), hash_password(password)
        self.assertNotEqual(first, second)
        self.assertTrue(verify_password(password, first))
        self.assertFalse(verify_password("wrong password", first))
        self.assertFalse(verify_password(password, "invalid"))

    def test_session_tokens_are_distinct_and_stored_as_digests(self):
        first, second = new_session_token(), new_session_token()
        self.assertNotEqual(first, second)
        self.assertNotEqual(first, session_token_digest(first))

    def test_encrypted_secrets_are_workspace_bound(self):
        key = Fernet.generate_key().decode()
        encrypted = encrypt_workspace_secret(key, 1, "private-token")
        self.assertNotIn("private-token", encrypted)
        self.assertEqual(decrypt_workspace_secret(key, 1, encrypted), "private-token")
        with self.assertRaises(ValueError):
            decrypt_workspace_secret(key, 2, encrypted)


if __name__ == "__main__":
    unittest.main()
