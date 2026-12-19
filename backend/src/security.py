import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import secrets
import time
import unicodedata


PASSWORD_ITERATIONS = 300_000
LOCAL_AUTH_SECRET = "local-development-only-secret-change-before-deploy"


class IdentityError(Exception):
    def __init__(self, status_code, message, code):
        self.status_code = status_code
        self.message = message
        self.code = code


def normalized_name(value):
    if not isinstance(value, str):
        return ""
    value = unicodedata.normalize("NFKC", value).casefold().replace("&", " and ")
    value = "".join(character if character.isalnum() else " " for character in value)
    return " ".join(value.split())


def normalized_email(value):
    if not isinstance(value, str):
        return ""
    return unicodedata.normalize("NFKC", value).strip().casefold()


def password_digest(password, salt=None):
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    return f"pbkdf2_sha256${PASSWORD_ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password, encoded_digest):
    try:
        algorithm, iteration_text, salt_hex, digest_hex = encoded_digest.split("$")
        if algorithm != "pbkdf2_sha256":
            return False
        iterations = int(iteration_text)
        if iterations < PASSWORD_ITERATIONS:
            return False
        actual = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), iterations
        ).hex()
    except (AttributeError, TypeError, ValueError):
        return False
    return hmac.compare_digest(actual, digest_hex)


def issue_token():
    token = secrets.token_urlsafe(32)
    return token, hashlib.sha256(token.encode("ascii")).hexdigest()


def issue_organizer_token(organizer_id):
    payload = json.dumps(
        {
            "sub": organizer_id,
            "exp": int(time.time()) + 12 * 60 * 60,
            "jti": secrets.token_hex(8),
        },
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    encoded_payload = base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")
    secret = _auth_secret()
    signature = hmac.new(
        secret,
        encoded_payload.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return f"{encoded_payload}.{signature}"


def _auth_secret():
    secret = os.getenv("THERMOSYNC_AUTH_SECRET", LOCAL_AUTH_SECRET).encode("utf-8")
    if len(secret) < 32:
        raise IdentityError(
            500,
            "Authentication is not configured securely.",
            "auth_not_configured",
        )
    return secret


def authenticated_principal(event, store):
    headers = event.get("headers") or {}
    authorization = next(
        (
            value
            for key, value in headers.items()
            if isinstance(key, str) and key.casefold() == "authorization"
        ),
        "",
    )
    if not isinstance(authorization, str) or not authorization.startswith("Bearer "):
        raise IdentityError(401, "Please sign in to continue.", "unauthorized")
    credential = authorization[7:].strip()
    principal_id, separator, token = credential.partition(".")
    if not separator or not principal_id or not token:
        raise IdentityError(401, "Your session is invalid. Please sign in again.", "invalid_token")
    if principal_id.startswith("u_"):
        try:
            token_bytes = token.encode("ascii")
        except UnicodeEncodeError as error:
            raise IdentityError(401, "Your session is invalid. Please sign in again.", "invalid_token") from error
        token_hash = hashlib.sha256(token_bytes).hexdigest()
        item = store.get(f"USER#{principal_id}", "PROFILE")
        role = "user"
        stored_hash = item.get("tokenHash") if item else None
        valid = isinstance(stored_hash, str) and hmac.compare_digest(stored_hash, token_hash)
    elif principal_id.startswith("o_"):
        item = store.get(f"ORG#{principal_id}", "ACCOUNT")
        role = "organizer"
        try:
            encoded_payload, signature = token.split(".", 1)
            if not encoded_payload.isascii() or not signature.isascii():
                raise ValueError("Organizer token must be ASCII.")
            if not re.fullmatch(r"[A-Za-z0-9_-]+", encoded_payload):
                raise ValueError("Organizer token payload is malformed.")
            if not re.fullmatch(r"[0-9a-f]{64}", signature):
                raise ValueError("Organizer token signature is malformed.")
            padding = "=" * (-len(encoded_payload) % 4)
            payload = json.loads(
                base64.b64decode(
                    encoded_payload + padding,
                    altchars=b"-_",
                    validate=True,
                ).decode("utf-8")
            )
            expires_at = int(payload["exp"])
        except (
            AttributeError,
            binascii.Error,
            KeyError,
            TypeError,
            UnicodeDecodeError,
            ValueError,
            json.JSONDecodeError,
        ):
            valid = False
        else:
            secret = _auth_secret()
            expected = hmac.new(
                secret,
                encoded_payload.encode("ascii"),
                hashlib.sha256,
            ).hexdigest()
            valid = (
                payload.get("sub") == principal_id
                and expires_at > int(time.time())
                and hmac.compare_digest(expected, signature)
            )
    else:
        item = None
        role = None
        valid = False
    if not item or not valid:
        raise IdentityError(401, "Your session is invalid. Please sign in again.", "invalid_token")
    return {"role": role, "id": principal_id, "item": item}
