"""Security primitives for the upcoming account-based workspace flow.

This module is not an authentication endpoint and does not enable accounts by itself.
"""

import hashlib
import hmac
import secrets

from cryptography.fernet import Fernet, InvalidToken


_ITERATIONS = 600_000


def hash_password(password: str) -> str:
    if len(password) < 8 or len(password) > 1024:
        raise ValueError("Password must be between 8 and 1024 characters")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, _ITERATIONS)
    return f"pbkdf2_sha256${_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, iterations, salt, expected = encoded.split("$")
        count = int(iterations)
        if algorithm != "pbkdf2_sha256" or count != _ITERATIONS or len(password) > 1024:
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), count)
        return hmac.compare_digest(actual, bytes.fromhex(expected))
    except (ValueError, TypeError):
        return False


def new_session_token() -> str:
    return secrets.token_urlsafe(32)


def session_token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def encrypt_workspace_secret(key: str, workspace_id: int, value: str) -> str:
    if workspace_id <= 0:
        raise ValueError("Invalid workspace")
    return Fernet(key.encode("ascii")).encrypt(f"{workspace_id}:".encode() + value.encode()).decode("ascii")


def decrypt_workspace_secret(key: str, workspace_id: int, ciphertext: str) -> str:
    try:
        plaintext = Fernet(key.encode("ascii")).decrypt(ciphertext.encode("ascii"))
        prefix = f"{workspace_id}:".encode()
        if not plaintext.startswith(prefix):
            raise ValueError("Workspace mismatch")
        return plaintext[len(prefix):].decode("utf-8")
    except (InvalidToken, UnicodeError) as exc:
        raise ValueError("Cannot decrypt workspace secret") from exc
