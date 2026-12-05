from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
import time
import threading
from collections import defaultdict, deque
from fastapi import Request

from .auth import (
    User,
    get_db,
    hash_password,
    verify_password,
    create_access_token,
    get_current_user,
    oauth2_scheme,
    revoke_access_token,
)
from .billing import plan_payload

router = APIRouter(prefix="/api/auth", tags=["Authentication"])
# Basic in-memory rate limiter (single-worker deployment)
_rate_limit_store = defaultdict(deque)
_rate_limit_lock = threading.Lock()

def enforce_rate_limit(request: Request, action: str, limit: int, window: int):
    client_ip = request.client.host if request.client else "unknown"
    key = (action, client_ip)
    now = time.monotonic()

    with _rate_limit_lock:
        attempts = _rate_limit_store[key]

        while attempts and now - attempts[0] >= window:
            attempts.popleft()

        if len(attempts) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Too many attempts. Please try again later."
            )

        attempts.append(now)

        # Remove expired entries for inactive IPs
        if len(_rate_limit_store) > 10000:
            for old_key in list(_rate_limit_store.keys()):
                old_attempts = _rate_limit_store[old_key]
                while old_attempts and now - old_attempts[0] >= 3600:
                    old_attempts.popleft()
                if not old_attempts:
                    del _rate_limit_store[old_key]



class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=72)


class UserResponse(BaseModel):
    id: int
    email: str
    is_active: bool
    plan: str = "free"
    subscription_status: str = "none"
    current_period_end: float | None = None
    cancel_at_period_end: bool = False


@router.post("/register", response_model=UserResponse, status_code=201)
def register(request: Request, data: RegisterRequest, db: Session = Depends(get_db)):
    enforce_rate_limit(request, "register", 5, 3600)
    email = str(data.email).strip().lower()

    if len(data.password.encode("utf-8")) > 72:
        raise HTTPException(
            status_code=400,
            detail="Password must not exceed 72 UTF-8 bytes"
        )

    existing_user = db.query(User).filter(User.email == email).first()

    if existing_user:
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists"
        )

    user = User(
        email=email,
        hashed_password=hash_password(data.password)
    )

    db.add(user)

    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="An account with this email already exists"
        )

    return user


@router.post("/login")
def login(
    request: Request,
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db)
):
    enforce_rate_limit(request, "login", 10, 900)
    email = form_data.username.strip().lower()

    user = db.query(User).filter(User.email == email).first()

    if not user or not verify_password(form_data.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account is disabled"
        )

    token = create_access_token(user.id)

    return {
        "access_token": token,
        "token_type": "bearer"
    }


@router.get("/me", response_model=UserResponse)
def get_me(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    plan = plan_payload(db, current_user.id)
    return {
        "id": current_user.id,
        "email": current_user.email,
        "is_active": current_user.is_active,
        "plan": plan["plan"],
        "subscription_status": plan["status"],
        "current_period_end": plan["currentPeriodEnd"],
        "cancel_at_period_end": plan["cancelAtPeriodEnd"],
    }


@router.post("/logout")
def logout(
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    revoke_access_token(token, db)
    return {"message": "Successfully logged out"}


