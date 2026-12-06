
"""HTTP routes for Google sign-in."""

import urllib.parse

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session

from .auth import get_db
from .oauth import (
    GOOGLE_AUTH_URL,
    GOOGLE_ISSUERS,
    GOOGLE_JWKS_URL,
    OAuthError,
    callback_url,
    create_oauth_state,
    exchange_google_code,
    frontend_redirect,
    google_client_id,
    issue_app_token,
    provider_configured,
    sign_in_user,
    verified_email,
    verify_oauth_state,
    verify_oidc_id_token,
)

router = APIRouter(prefix="/api/auth/oauth", tags=["OAuth"])

PROVIDERS = ("google",)


def _redirect(params: dict[str, str]) -> RedirectResponse:
    response = RedirectResponse(frontend_redirect(params), status_code=303)
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


def _failure(message: str) -> RedirectResponse:
    return _redirect({"oauth_error": message})


def _success(token: str, provider: str) -> RedirectResponse:
    return _redirect({"oauth_token": token, "oauth_provider": provider})


@router.get("/providers")
def oauth_providers():
    """Which social sign-in providers are available."""
    return {provider: provider_configured(provider) for provider in PROVIDERS}


@router.get("/{provider}/start")
def oauth_start(provider: str, request: Request):
    if provider not in PROVIDERS:
        raise HTTPException(status_code=404, detail="Unknown sign-in provider")

    if not provider_configured(provider):
        setup = (
            "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the API server, then "
            f"register {callback_url(request, 'google')} as an authorized redirect URI."
        )
        return _failure(f"Google sign-in is not configured. {setup}")

    state, nonce = create_oauth_state(provider)
    redirect_uri = callback_url(request, provider)

    params = {
        "client_id": google_client_id(),
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "access_type": "online",
        "prompt": "select_account",
    }
    url = f"{GOOGLE_AUTH_URL}?{urllib.parse.urlencode(params)}"

    response = RedirectResponse(url, status_code=302)
    response.headers["Cache-Control"] = "no-store"
    return response


@router.get("/google/callback")
def google_callback(
    request: Request,
    code: str = "",
    state: str = "",
    error: str = "",
    error_description: str = "",
    db: Session = Depends(get_db),
):
    if error:
        return _failure(error_description or "Google sign-in was cancelled.")
    if not code or not state:
        return _failure("Google did not return a sign-in code.")

    try:
        payload = verify_oauth_state(state, "google")
        id_token = exchange_google_code(code, callback_url(request, "google"))
        claims = verify_oidc_id_token(
            id_token,
            issuers=GOOGLE_ISSUERS,
            audience=google_client_id(),
            jwks_url=GOOGLE_JWKS_URL,
            nonce=payload.get("nonce"),
        )
        email = verified_email(claims, "google")
        user = sign_in_user(db, email, "google")
        token = issue_app_token(user)
    except OAuthError as reason:
        return _failure(reason.message)

    return _success(token, "google")
