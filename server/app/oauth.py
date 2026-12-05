"""Google and Apple (OpenID Connect) sign-in helpers.

All credentials come from the environment; nothing is hardcoded.  Google uses
the authorization-code flow, Apple posts an ID token back with ``form_post``.
Both end with the same application JWT used by email/password login, so existing
accounts and sessions keep working unchanged.
"""

import base64
import hashlib
import json
import os
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from jose import JWTError, jwk, jwt
from jose.exceptions import JWKError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .auth import ALGORITHM, SECRET_KEY, User, create_access_token, hash_password

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("https://accounts.google.com", "accounts.google.com")

APPLE_AUTH_URL = "https://appleid.apple.com/auth/authorize"
APPLE_JWKS_URL = "https://appleid.apple.com/auth/keys"
APPLE_ISSUER = "https://appleid.apple.com"

STATE_TTL_SECONDS = 600
JWKS_TTL_SECONDS = 3600
HTTP_TIMEOUT_SECONDS = 15


class OAuthError(Exception):
    """A sign-in failure with a message that is safe to show to the person."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def google_client_id() -> str:
    return _env("GOOGLE_CLIENT_ID")


def google_client_secret() -> str:
    return _env("GOOGLE_CLIENT_SECRET")


def apple_client_id() -> str:
    return _env("APPLE_CLIENT_ID")


def provider_configured(provider: str) -> bool:
    if provider == "google":
        return bool(google_client_id() and google_client_secret())
    if provider == "apple":
        return bool(apple_client_id())
    return False


def frontend_origin() -> str:
    configured = _env("FRONTEND_URL")
    if configured:
        return configured.rstrip("/")
    cors = _env("CORS_ORIGINS")
    if cors:
        return cors.split(",")[0].strip().rstrip("/")
    return "http://localhost:5173"


def frontend_redirect(params: dict[str, str]) -> str:
    """Sends the result back in the fragment so it never reaches server logs."""
    return f"{frontend_origin()}/#{urllib.parse.urlencode(params)}"


def api_origin(request) -> str:
    configured = _env("OAUTH_REDIRECT_BASE")
    if configured:
        return configured.rstrip("/")
    return str(request.base_url).rstrip("/")


def callback_url(request, provider: str) -> str:
    return f"{api_origin(request)}/api/auth/oauth/{provider}/callback"


def create_oauth_state(provider: str) -> tuple[str, str]:
    nonce = secrets.token_urlsafe(24)
    payload = {
        "typ": "oauth_state",
        "provider": provider,
        "nonce": nonce,
        "jti": secrets.token_hex(8),
        "exp": int(time.time()) + STATE_TTL_SECONDS,
    }
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM), nonce


def verify_oauth_state(state: str, provider: str) -> dict:
    try:
        payload = jwt.decode(state, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        raise OAuthError("The sign-in session expired. Please try again.")

    if payload.get("typ") != "oauth_state" or payload.get("provider") != provider:
        raise OAuthError("The sign-in response did not match this request.")

    return payload


# --------------------------------------------------------------------------
# OIDC ID token verification
# --------------------------------------------------------------------------

_jwks_cache: dict[str, tuple[float, list[dict]]] = {}
_jwks_lock = threading.Lock()


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _jwt_header(token: str) -> dict:
    try:
        header = json.loads(_b64url_decode(token.split(".")[0]))
    except (IndexError, ValueError, json.JSONDecodeError):
        raise OAuthError("The sign-in provider returned an invalid token.")
    if not isinstance(header, dict):
        raise OAuthError("The sign-in provider returned an invalid token.")
    return header


def _fetch_jwks(url: str) -> list[dict]:
    with _jwks_lock:
        cached = _jwks_cache.get(url)
        if cached and time.time() - cached[0] < JWKS_TTL_SECONDS:
            return cached[1]

    request = urllib.request.Request(
        url,
        headers={"Accept": "application/json", "User-Agent": "ClipAnything/1.0"},
    )
    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            keys = json.load(response).get("keys", [])
    except (urllib.error.URLError, OSError, ValueError):
        # A known-good cached key set still works during a provider hiccup.
        if cached:
            return cached[1]
        raise OAuthError("We could not reach the sign-in provider. Please try again.", 502)

    if not isinstance(keys, list) or not keys:
        raise OAuthError("The sign-in provider did not return usable signing keys.", 502)

    with _jwks_lock:
        _jwks_cache[url] = (time.time(), keys)
    return keys


def _nonce_matches(expected: str | None, actual: str | None) -> bool:
    if not expected:
        return True
    if actual == expected:
        return True
    # Some Apple clients send the SHA-256 of the nonce instead of the raw value.
    digest = hashlib.sha256(expected.encode("utf-8")).digest()
    return actual in (digest.hex(), base64.urlsafe_b64encode(digest).rstrip(b"=").decode())


def verify_oidc_id_token(
    token: str,
    *,
    issuers: tuple[str, ...],
    audience: str,
    jwks_url: str,
    nonce: str | None = None,
) -> dict:
    header = _jwt_header(token)
    algorithm = header.get("alg")
    if algorithm not in ("RS256", "ES256"):
        raise OAuthError("The sign-in provider used an unsupported token algorithm.")

    keys = _fetch_jwks(jwks_url)
    kid = header.get("kid")
    key_data = next((key for key in keys if key.get("kid") == kid), None)
    if key_data is None and len(keys) == 1:
        key_data = keys[0]
    if key_data is None:
        raise OAuthError("The sign-in provider token could not be verified.")

    try:
        public_key = jwk.construct(key_data, algorithm=algorithm).to_pem()
        claims = jwt.decode(
            token,
            public_key,
            algorithms=[algorithm],
            options={"verify_aud": False, "verify_iss": False, "verify_at_hash": False},
        )
    except (JWTError, JWKError, ValueError, TypeError):
        raise OAuthError("The sign-in provider token could not be verified.")

    try:
        expires_at = int(claims["exp"])
    except (KeyError, TypeError, ValueError):
        raise OAuthError("The sign-in provider token has no expiry.")
    if expires_at <= time.time():
        raise OAuthError("The sign-in provider token has expired.")

    issuer = claims.get("iss")
    if issuer not in issuers:
        raise OAuthError("The sign-in response came from an unexpected issuer.")

    audience_claim = claims.get("aud")
    audiences = audience_claim if isinstance(audience_claim, list) else [audience_claim]
    if audience not in audiences:
        raise OAuthError("The sign-in response was meant for another application.")

    if not _nonce_matches(nonce, claims.get("nonce")):
        raise OAuthError("The sign-in response did not match this request.")

    return claims


def verified_email(claims: dict, provider: str) -> str:
    email = str(claims.get("email") or "").strip().lower()
    if not email:
        raise OAuthError(
            f"{provider.title()} did not share an email address. "
            "Allow email access and try again."
        )

    if provider == "google":
        verified = claims.get("email_verified")
        if verified not in (True, "true", "True", 1, "1"):
            raise OAuthError("Google has not verified this email address.")

    return email


# --------------------------------------------------------------------------
# Provider exchanges
# --------------------------------------------------------------------------


def exchange_google_code(code: str, redirect_uri: str) -> str:
    body = urllib.parse.urlencode({
        "code": code,
        "client_id": google_client_id(),
        "client_secret": google_client_secret(),
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }).encode("utf-8")

    request = urllib.request.Request(
        GOOGLE_TOKEN_URL,
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json",
            "User-Agent": "ClipAnything/1.0",
        },
    )

    try:
        with urllib.request.urlopen(request, timeout=HTTP_TIMEOUT_SECONDS) as response:
            data = json.load(response)
    except urllib.error.HTTPError:
        raise OAuthError("Google rejected the sign-in request. Please try again.", 502)
    except (urllib.error.URLError, OSError, ValueError):
        raise OAuthError("We could not reach Google. Please try again.", 502)

    id_token = data.get("id_token") if isinstance(data, dict) else None
    if not id_token:
        raise OAuthError("Google did not return an identity token.", 502)
    return id_token


def sign_in_user(db: Session, email: str, provider: str) -> User:
    """Finds the account by verified email or creates it; existing accounts keep
    their password so email/password login continues to work."""
    email = email.strip().lower()
    user = db.query(User).filter(User.email == email).first()

    if user:
        if not user.is_active:
            raise OAuthError("This account is disabled.", 403)
        return user

    user = User(email=email, hashed_password=hash_password(secrets.token_urlsafe(48)))
    db.add(user)

    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        user = db.query(User).filter(User.email == email).first()
        if user is None:
            raise OAuthError("The account could not be created. Please try again.", 500)

    return user


def issue_app_token(user: User) -> str:
    return create_access_token(user.id)
