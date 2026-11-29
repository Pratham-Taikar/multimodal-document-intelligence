"""API Dependencies: Database sessions and authenticated user resolution."""

import hmac
import uuid
from typing import Dict, Optional
from fastapi import Depends, Header, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.core.config import settings
from app.db.session import get_db
from app.models.entities import User


async def get_current_user(
    x_user_id: Optional[str] = Header(None, alias="X-User-Id"),
    x_service_secret: Optional[str] = Header(None, alias="X-Service-Secret"),
    authorization: Optional[str] = Header(None, alias="Authorization"),
    session: AsyncSession = Depends(get_db),
) -> User:
    """
    Resolves the authenticated User from request headers.
    Enforces that all database operations belong to this authenticated user.
    When INTERNAL_SERVICE_SECRET is configured in production, requires matching X-Service-Secret.
    """
    if settings.INTERNAL_SERVICE_SECRET and settings.APP_ENV == "production":
        if not x_service_secret or not hmac.compare_digest(
            x_service_secret, settings.INTERNAL_SERVICE_SECRET
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or missing service authentication header",
            )

    user_identifier = x_user_id
    if not user_identifier and authorization:
        # Support "Bearer <uuid>"
        parts = authorization.split()
        if len(parts) == 2 and parts[0].lower() == "bearer":
            user_identifier = parts[1]

    if not user_identifier:
        # Default dev user fallback if none provided
        user_identifier = "default_user"

    # 1. Try parsing as UUID
    user = None
    try:
        user_uuid = uuid.UUID(user_identifier)
        user = await session.get(User, user_uuid)
    except ValueError:
        # Not a UUID; lookup by email or mongo_id
        stmt = select(User).where(
            (User.email == user_identifier) | (User.mongo_id == user_identifier)
        )
        result = await session.execute(stmt)
        user = result.scalar_one_or_none()

    if not user:
        if user_identifier == "default_user":
            stmt = select(User).where(User.email == "dev@askmynotes.studio")
            result = await session.execute(stmt)
            user = result.scalar_one_or_none()
            if not user:
                user = User(
                    email="dev@askmynotes.studio",
                    name="Studio Developer",
                )
                session.add(user)
                await session.commit()
                await session.refresh(user)
        else:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"User {user_identifier} not authenticated or not found",
            )

    return user


async def get_request_ai_keys(
    x_gemini_key: Optional[str] = Header(None, alias="X-Gemini-Key"),
    x_groq_key: Optional[str] = Header(None, alias="X-Groq-Key"),
) -> Dict[str, Optional[str]]:
    """Extract optional per-request AI provider keys without logging them."""
    return {
        "gemini_api_key": x_gemini_key.strip() if x_gemini_key else None,
        "groq_api_key": x_groq_key.strip() if x_groq_key else None,
    }
