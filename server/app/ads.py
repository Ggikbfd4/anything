"""Rewarded-ad download grants.

A Free download needs one completed rewarded ad per clip. The browser cannot
declare an ad as watched: it opens an ad session, and the ad provider's
server-to-server verification (SSV) callback marks that session rewarded.
Only then can the download endpoint consume it, once.

The SSV contract is provider-neutral and documented in ``server/README.md``:

    POST /api/ads/ssv?key=<REWARDED_AD_SSV_SECRET>
    {"session_id": "...", "token": "..."}

``token`` is the per-session HMAC returned by ``POST /api/ads/session``; the
``key`` is a server secret known to the ad provider, never to the browser. If
no provider is configured the API reports that honestly and Free downloads
stay locked instead of showing a fake timer.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import time
import uuid

from sqlalchemy import Column, Float, Integer, String
from sqlalchemy.orm import Session

from .auth import Base, engine

AD_SESSION_TTL_SECONDS = 30 * 60


class AdSession(Base):
    __tablename__ = "ad_sessions"

    id = Column(String(64), primary_key=True)
    user_id = Column(Integer, index=True, nullable=False)
    job_id = Column(String(64), index=True, nullable=False)
    clip_name = Column(String(128), nullable=False)
    status = Column(String(16), default="pending", nullable=False)
    created_at = Column(Float, nullable=False)
    expires_at = Column(Float, nullable=False)
    rewarded_at = Column(Float)
    consumed_at = Column(Float)


Base.metadata.create_all(bind=engine)


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def ad_provider() -> str:
    return _env("REWARDED_AD_PROVIDER")


def ssv_secret() -> str:
    return _env("REWARDED_AD_SSV_SECRET")


def ad_server_configured() -> bool:
    """A provider and a shared SSV secret are both needed for real rewards."""

    return bool(ad_provider() and ssv_secret())


def ad_public_config() -> dict:
    return {
        "provider": ad_provider() or None,
        "configured": ad_server_configured(),
        "rewardRequired": True,
        "ssvConfigured": bool(ssv_secret()),
    }


def _session_token(session_id: str, user_id: int, job_id: str, clip_name: str) -> str:
    secret = ssv_secret()
    if not secret:
        return ""
    message = f"{session_id}:{int(user_id)}:{job_id}:{clip_name}".encode()
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


def create_session(db: Session, user_id: int, job_id: str, clip_name: str) -> dict:
    now = time.time()
    session = AdSession(
        id=uuid.uuid4().hex,
        user_id=int(user_id),
        job_id=str(job_id),
        clip_name=str(clip_name),
        status="pending",
        created_at=now,
        expires_at=now + AD_SESSION_TTL_SECONDS,
    )
    db.add(session)
    db.commit()
    return {
        "sessionId": session.id,
        "token": _session_token(session.id, user_id, job_id, clip_name),
        "expiresAt": session.expires_at,
        "provider": ad_provider() or None,
        "configured": ad_server_configured(),
    }


def session_for(db: Session, session_id: str, user_id: int) -> AdSession | None:
    return db.query(AdSession).filter(
        AdSession.id == str(session_id), AdSession.user_id == int(user_id)
    ).first()


def session_payload(session: AdSession) -> dict:
    return {
        "sessionId": session.id,
        "status": session.status,
        "jobId": session.job_id,
        "clipName": session.clip_name,
        "expiresAt": session.expires_at,
        "rewardedAt": session.rewarded_at,
    }


def reward_session(db: Session, session_id: str, token: str, key: str) -> bool:
    """Provider SSV callback: validate the shared key and the per-session HMAC."""

    expected_key = ssv_secret()
    if not expected_key or not key or not hmac.compare_digest(str(key), expected_key):
        return False

    session = db.query(AdSession).filter(AdSession.id == str(session_id)).first()
    if session is None:
        return False

    expected_token = _session_token(
        session.id, session.user_id, session.job_id, session.clip_name
    )
    if not expected_token or not hmac.compare_digest(str(token), expected_token):
        return False
    # Providers retry callbacks; an already rewarded session is acknowledged
    # instead of turning a successful ad into an error response.
    if session.status in {"rewarded", "consumed"}:
        return True
    if session.status != "pending" or session.expires_at <= time.time():
        return False

    session.status = "rewarded"
    session.rewarded_at = time.time()
    db.add(session)
    db.commit()
    return True


def consume_grant(db: Session, user_id: int, job_id: str, clip_name: str) -> bool:
    """Use one rewarded, unexpired grant for exactly this clip."""

    return consume_grants(db, user_id, job_id, [clip_name])


def consume_grants(db: Session, user_id: int, job_id: str, clip_names: list[str]) -> bool:
    """Consume one grant per clip in a single transaction.

    Either every clip has a rewarded grant or nothing is consumed, so a failed
    ZIP download never silently spends the grants of the first clips.
    """

    names = [str(name) for name in clip_names]
    if not names:
        return True
    sessions: list[AdSession] = []
    for name in names:
        session = db.query(AdSession).filter(
            AdSession.user_id == int(user_id),
            AdSession.job_id == str(job_id),
            AdSession.clip_name == name,
            AdSession.status == "rewarded",
            AdSession.consumed_at.is_(None),
            AdSession.expires_at > time.time(),
        ).order_by(AdSession.rewarded_at.asc()).first()
        if session is None:
            db.rollback()
            return False
        sessions.append(session)

    now = time.time()
    for session in sessions:
        session.status = "consumed"
        session.consumed_at = now
        db.add(session)
    db.commit()
    return True


def grant_count(db: Session, user_id: int, job_id: str, clip_name: str) -> int:
    return db.query(AdSession).filter(
        AdSession.user_id == int(user_id),
        AdSession.job_id == str(job_id),
        AdSession.clip_name == str(clip_name),
        AdSession.status == "rewarded",
        AdSession.consumed_at.is_(None),
        AdSession.expires_at > time.time(),
    ).count()


def new_nonce() -> str:
    return secrets.token_urlsafe(12)
