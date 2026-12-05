"""HTTP routes for Paddle Billing and the account's plan."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from .auth import User, get_current_user, get_db
from .billing import (
    PaddleError,
    apply_paddle_event,
    create_checkout_transaction,
    create_portal_session,
    paddle_configured,
    paddle_public_config,
    paddle_webhook_secret,
    plan_payload,
    verify_webhook_signature,
)

router = APIRouter(prefix="/api/billing", tags=["Billing"])


@router.get("/config")
def billing_config():
    """Public checkout configuration. Contains no secret key."""

    return paddle_public_config()


@router.get("/subscription")
def billing_subscription(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return plan_payload(db, current_user.id)


@router.post("/checkout")
def billing_checkout(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not paddle_configured():
        raise HTTPException(503, "Paddle checkout is not configured on this server.")
    try:
        return create_checkout_transaction(db, current_user.id, current_user.email)
    except PaddleError as exc:
        raise HTTPException(exc.status_code, exc.message) from exc


@router.post("/portal")
def billing_portal(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        return create_portal_session(db, current_user.id)
    except PaddleError as exc:
        raise HTTPException(exc.status_code, exc.message) from exc


@router.post("/webhook")
async def paddle_webhook(request: Request, db: Session = Depends(get_db)):
    """Paddle's server-to-server notification.

    Nothing here trusts the request body until the signature over the exact raw
    bytes has been verified with the webhook secret.
    """

    secret = paddle_webhook_secret()
    if not secret:
        raise HTTPException(503, "Paddle webhooks are not configured on this server.")

    raw = await request.body()
    signature = request.headers.get("Paddle-Signature", "")
    if not verify_webhook_signature(raw, signature, secret):
        raise HTTPException(401, "Invalid Paddle webhook signature.")

    try:
        event = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(400, "Invalid Paddle webhook payload.") from exc
    if not isinstance(event, dict):
        raise HTTPException(400, "Invalid Paddle webhook payload.")

    apply_paddle_event(db, event)
    # Paddle retries anything that is not 2xx; duplicates are acknowledged too.
    return {"received": True}
