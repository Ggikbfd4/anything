"""Free/Pro plans and Paddle Billing integration.

The frontend may *show* a plan, but only this module decides it. A Pro plan is
granted from a Paddle webhook whose ``Paddle-Signature`` was verified with the
webhook secret; a browser request can never set the plan.

Configuration (all server-side except the client token):

- ``PADDLE_ENVIRONMENT``: ``sandbox`` (default) or ``production``.
- ``PADDLE_API_KEY``: secret API key used to create checkout transactions and
  customer portal sessions. Never sent to the browser.
- ``PADDLE_CLIENT_TOKEN``: public Paddle.js client token.
- ``PADDLE_PRICE_ID``: the $10/month recurring price (``pri_...``).
- ``PADDLE_WEBHOOK_SECRET``: secret used to verify webhook signatures.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, Float, Integer, String
from sqlalchemy.orm import Session

from .auth import Base, SessionLocal, User, engine

FREE = "free"
PRO = "pro"
PRO_PRICE_USD_MONTH = 10

# The product rule is enforced on the server as well as shown in the UI.
FREE_MAX_CLIPS = (3, 5)
PRO_MAX_CLIPS = (3, 5, 8, 10)
FREE_CAPTION_STYLES = ("hormozi", "creator-pop", "tiktok-hype")

WEBHOOK_TOLERANCE_SECONDS = 300
PAST_DUE_GRACE_SECONDS = 3 * 24 * 3600
PLAN_CACHE_SECONDS = 20


class Subscription(Base):
    """One subscription row per user (the latest Paddle subscription)."""

    __tablename__ = "subscriptions"

    user_id = Column(Integer, primary_key=True)
    plan = Column(String(16), default=FREE, nullable=False)
    status = Column(String(32), default="none", nullable=False)
    paddle_customer_id = Column(String(64), index=True)
    paddle_subscription_id = Column(String(64), index=True)
    price_id = Column(String(64))
    current_period_end = Column(Float)
    cancel_at_period_end = Column(Boolean, default=False, nullable=False)
    updated_at = Column(Float, default=lambda: time.time(), nullable=False)


class PaddleEvent(Base):
    """Processed webhook ids, so a retried delivery is applied only once."""

    __tablename__ = "paddle_events"

    event_id = Column(String(64), primary_key=True)
    event_type = Column(String(64), nullable=False)
    received_at = Column(Float, default=lambda: time.time(), nullable=False)


# auth.py already created its tables at import time; these models are declared
# afterwards, so create the new tables explicitly. ``create_all`` is additive
# and never touches existing rows.
Base.metadata.create_all(bind=engine)


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def paddle_environment() -> str:
    value = _env("PADDLE_ENVIRONMENT").lower()
    return value if value in {"sandbox", "production"} else "sandbox"


def paddle_api_base() -> str:
    if paddle_environment() == "production":
        return "https://api.paddle.com"
    return "https://sandbox-api.paddle.com"


def paddle_client_token() -> str:
    return _env("PADDLE_CLIENT_TOKEN")


def paddle_price_id() -> str:
    return _env("PADDLE_PRICE_ID")


def paddle_api_key() -> str:
    return _env("PADDLE_API_KEY")


def paddle_webhook_secret() -> str:
    return _env("PADDLE_WEBHOOK_SECRET")


def paddle_configured() -> bool:
    """Checkout is possible only when the server has its secret key and price."""

    return bool(paddle_api_key() and paddle_price_id())


def paddle_public_config() -> dict:
    return {
        "provider": "paddle",
        "environment": paddle_environment(),
        "configured": paddle_configured() and bool(paddle_client_token()),
        "clientToken": paddle_client_token(),
        "priceId": paddle_price_id(),
        "priceUsd": PRO_PRICE_USD_MONTH,
        "webhookConfigured": bool(paddle_webhook_secret()),
    }


# ---------------------------------------------------------------------------
# Plan state
# ---------------------------------------------------------------------------


def _as_timestamp(value) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.timestamp()


def subscription_for(db: Session, user_id: int) -> Subscription | None:
    return db.query(Subscription).filter(Subscription.user_id == int(user_id)).first()


def subscription_grants_pro(subscription: Subscription | None, now: float | None = None) -> bool:
    """Whether this subscription currently gives Pro access.

    A cancelled subscription keeps Pro until the paid period ends, and a failed
    payment keeps it during a short grace period so a transient card failure
    does not lock the user out mid-session.
    """

    if subscription is None:
        return False
    current = time.time() if now is None else now
    status = (subscription.status or "").lower()
    end = subscription.current_period_end
    end = float(end) if end is not None else None

    if status in {"active", "trialing"}:
        return end is None or end > current
    if status == "past_due":
        return end is not None and current < end + PAST_DUE_GRACE_SECONDS
    if status == "canceled":
        return end is not None and current < end
    return False


def plan_for(db: Session, user_id: int) -> str:
    return PRO if subscription_grants_pro(subscription_for(db, user_id)) else FREE


def plan_payload(db: Session, user_id: int) -> dict:
    subscription = subscription_for(db, user_id)
    plan = PRO if subscription_grants_pro(subscription) else FREE
    return {
        "plan": plan,
        "status": (subscription.status if subscription else "none"),
        "provider": "paddle",
        "priceUsd": PRO_PRICE_USD_MONTH,
        "currentPeriodEnd": subscription.current_period_end if subscription else None,
        "cancelAtPeriodEnd": bool(subscription.cancel_at_period_end) if subscription else False,
        "hasCustomer": bool(subscription and subscription.paddle_customer_id),
    }


# A tiny cache keeps the expiry scan and the job list from hitting SQLite once
# per project. Webhook changes clear it immediately.
_plan_cache: dict[int, tuple[float, str]] = {}
_plan_cache_lock = threading.Lock()


def invalidate_plan_cache(user_id: int | None = None) -> None:
    with _plan_cache_lock:
        if user_id is None:
            _plan_cache.clear()
        else:
            _plan_cache.pop(int(user_id), None)


def effective_plan_for_owner(user_id: int) -> str:
    key = int(user_id)
    now = time.time()
    with _plan_cache_lock:
        cached = _plan_cache.get(key)
        if cached and now - cached[0] < PLAN_CACHE_SECONDS:
            return cached[1]
    db = SessionLocal()
    try:
        plan = plan_for(db, key)
    except Exception:
        plan = FREE
    finally:
        db.close()
    with _plan_cache_lock:
        _plan_cache[key] = (now, plan)
    return plan


# ---------------------------------------------------------------------------
# Paddle API (server-side only)
# ---------------------------------------------------------------------------


class PaddleError(Exception):
    def __init__(self, message: str, status_code: int = 502):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def paddle_request(method: str, path: str, payload: dict | None = None) -> dict:
    key = paddle_api_key()
    if not key:
        raise PaddleError("Paddle is not configured on this server.", 503)
    body = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(
        f"{paddle_api_base()}{path}",
        data=body,
        method=method,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "ClipAnything/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read().decode("utf-8") or "{}"
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")[:500]
        raise PaddleError(f"Paddle rejected the request ({exc.code}): {detail}", 502) from exc
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise PaddleError(f"Could not reach Paddle: {exc}", 502) from exc


def create_checkout_transaction(db: Session, user_id: int, email: str) -> dict:
    price = paddle_price_id()
    if not paddle_api_key() or not price:
        raise PaddleError("Paddle checkout is not configured on this server.", 503)

    subscription = subscription_for(db, user_id)
    payload: dict = {
        "items": [{"price_id": price, "quantity": 1}],
        "custom_data": {"user_id": str(int(user_id))},
        "collection_mode": "automatic",
    }
    if subscription and subscription.paddle_customer_id:
        payload["customer_id"] = subscription.paddle_customer_id
    else:
        payload["customer"] = {"email": email}

    data = paddle_request("POST", "/transactions", payload)
    transaction = (data or {}).get("data") or {}
    transaction_id = transaction.get("id")
    if not transaction_id:
        raise PaddleError("Paddle did not return a checkout transaction.", 502)
    return {"transactionId": transaction_id}


def create_portal_session(db: Session, user_id: int) -> dict:
    subscription = subscription_for(db, user_id)
    if not subscription or not subscription.paddle_customer_id:
        raise PaddleError("There is no Paddle customer for this account yet.", 404)
    data = paddle_request(
        "POST", f"/customers/{subscription.paddle_customer_id}/portal-sessions", {}
    )
    urls = ((data or {}).get("data") or {}).get("urls") or {}
    general = urls.get("general") or {}
    overview = general.get("overview") or urls.get("overview")
    if not overview:
        raise PaddleError("Paddle did not return a subscription management link.", 502)
    return {"url": overview}


# ---------------------------------------------------------------------------
# Webhook verification and processing
# ---------------------------------------------------------------------------


def verify_webhook_signature(
    raw_body: bytes,
    signature_header: str,
    secret: str,
    tolerance: int = WEBHOOK_TOLERANCE_SECONDS,
    now: float | None = None,
) -> bool:
    """Verify Paddle's ``ts=...;h1=...`` HMAC-SHA256 signature.

    The timestamp is checked against the current clock so a captured delivery
    cannot be replayed later. Multiple h1 values are accepted (Paddle may rotate
    secrets during a delivery window).
    """

    if not secret or not signature_header:
        return False
    parts: dict[str, list[str]] = {}
    for piece in signature_header.split(";"):
        key, _, value = piece.partition("=")
        if key and value:
            parts.setdefault(key.strip(), []).append(value.strip())
    timestamps = parts.get("ts") or []
    hashes = parts.get("h1") or []
    if not timestamps or not hashes:
        return False
    try:
        timestamp = int(timestamps[0])
    except ValueError:
        return False
    current = time.time() if now is None else now
    if abs(current - timestamp) > max(1, int(tolerance)):
        return False
    signed = f"{timestamp}:".encode() + raw_body
    expected = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(expected, candidate) for candidate in hashes)


def _subscription_row(db: Session, data: dict) -> Subscription | None:
    subscription_id = str(data.get("id") or "")
    customer_id = str(data.get("customer_id") or "")
    custom = data.get("custom_data") or {}
    user_id = None
    try:
        if custom.get("user_id") is not None:
            user_id = int(custom["user_id"])
    except (TypeError, ValueError):
        user_id = None

    row = None
    if subscription_id:
        row = db.query(Subscription).filter(
            Subscription.paddle_subscription_id == subscription_id
        ).first()
    if row is None and user_id is not None:
        row = db.query(Subscription).filter(Subscription.user_id == user_id).first()
    if row is None and customer_id:
        row = db.query(Subscription).filter(
            Subscription.paddle_customer_id == customer_id
        ).first()
    if row is None and user_id is not None:
        if db.query(User).filter(User.id == user_id).first() is None:
            return None
        row = Subscription(user_id=user_id, status="none", plan=FREE)
    return row


def _apply_subscription_event(db: Session, data: dict) -> Subscription | None:
    row = _subscription_row(db, data)
    if row is None:
        # A subscription for an account that does not exist here must never
        # create access. The webhook is acknowledged and ignored.
        return None

    status = str(data.get("status") or row.status or "none").lower()
    period = data.get("current_billing_period") or {}
    ends = _as_timestamp(period.get("ends_at"))
    scheduled = data.get("scheduled_change") or {}

    row.status = status
    # ``plan`` records the entitlement intent. ``subscription_grants_pro`` is
    # still the authority on whether access is active right now.
    row.plan = PRO if status in {"active", "trialing", "past_due", "canceled"} else FREE
    row.paddle_subscription_id = str(data.get("id") or row.paddle_subscription_id or "")
    row.paddle_customer_id = str(data.get("customer_id") or row.paddle_customer_id or "")
    if ends is not None:
        row.current_period_end = ends
    row.cancel_at_period_end = bool(
        data.get("cancel_at_period_end")
        or (isinstance(scheduled, dict) and scheduled.get("action") == "cancel")
    )
    items = data.get("items") or []
    if items and isinstance(items[0], dict) and items[0].get("price_id"):
        row.price_id = str(items[0]["price_id"])
    row.updated_at = time.time()
    db.add(row)
    return row


def _apply_payment_failure(db: Session, data: dict) -> Subscription | None:
    subscription_id = str(data.get("subscription_id") or "")
    customer_id = str(data.get("customer_id") or "")
    row = None
    if subscription_id:
        row = db.query(Subscription).filter(
            Subscription.paddle_subscription_id == subscription_id
        ).first()
    if row is None and customer_id:
        row = db.query(Subscription).filter(
            Subscription.paddle_customer_id == customer_id
        ).first()
    if row is not None:
        row.status = "past_due"
        row.updated_at = time.time()
        db.add(row)
    return row


def apply_paddle_event(db: Session, event: dict) -> bool:
    """Apply one verified event exactly once. Returns False for a duplicate."""

    event_id = str(event.get("event_id") or "")
    event_type = str(event.get("event_type") or "")
    if not event_id or not event_type:
        return False

    existing = db.query(PaddleEvent).filter(PaddleEvent.event_id == event_id).first()
    if existing is not None:
        return False

    data = event.get("data") or {}
    row = None
    if event_type.startswith("subscription."):
        row = _apply_subscription_event(db, data)
    elif event_type in {"transaction.payment_failed", "transaction.past_due"}:
        row = _apply_payment_failure(db, data)
    elif event_type == "transaction.completed":
        # The subscription.* events carry the authoritative status. This only
        # links an early customer id so the portal works after the first payment.
        custom = data.get("custom_data") or {}
        try:
            user_id = int(custom.get("user_id")) if custom.get("user_id") is not None else None
        except (TypeError, ValueError):
            user_id = None
        if user_id is not None and data.get("customer_id"):
            row = db.query(Subscription).filter(Subscription.user_id == user_id).first()
            if row is None and db.query(User).filter(User.id == user_id).first() is not None:
                row = Subscription(user_id=user_id, status="none", plan=FREE)
            if row is not None:
                row.paddle_customer_id = str(data["customer_id"])
                if data.get("subscription_id"):
                    row.paddle_subscription_id = str(data["subscription_id"])
                row.updated_at = time.time()
                db.add(row)

    db.add(PaddleEvent(event_id=event_id, event_type=event_type))
    db.commit()
    if row is not None:
        invalidate_plan_cache(row.user_id)
    return True
