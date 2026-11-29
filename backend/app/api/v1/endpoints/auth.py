"""Identity bridge endpoint for synchronizing Express session users/subjects into PostgreSQL."""

import hmac
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.session import get_db
from app.models.entities import Subject, User, utc_now
from app.schemas.domain import UserSubjectSyncRequest, UserSubjectSyncResponse

router = APIRouter(prefix="/auth", tags=["Identity Sync"])


@router.post("/sync", response_model=UserSubjectSyncResponse)
async def sync_user_and_subject(
    payload: UserSubjectSyncRequest,
    x_service_secret: Optional[str] = Header(None, alias="X-Service-Secret"),
    session: AsyncSession = Depends(get_db),
):
    """
    Idempotently resolve or provision a PostgreSQL User (by mongo_id or email)
    and optional Subject for the authenticated Express session.
    """
    if settings.INTERNAL_SERVICE_SECRET and settings.APP_ENV == "production":
        if not x_service_secret or not hmac.compare_digest(
            x_service_secret, settings.INTERNAL_SERVICE_SECRET
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Unauthorized service sync request",
            )

    mongo_uid = (payload.mongo_user_id or "").strip()
    if not mongo_uid:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="mongo_user_id is required")

    email = (payload.email or f"{mongo_uid}@askmynotes.local").strip().lower()
    name = (payload.name or email.split("@")[0] or "User").strip()

    # Look up by mongo_id first, then fall back to email using .scalars().first()
    # to remain resilient against legacy duplicate rows without throwing MultipleResultsFound.
    user = (
        await session.execute(select(User).where(User.mongo_id == mongo_uid))
    ).scalars().first()
    if user is None:
        user = (
            await session.execute(select(User).where(User.email == email))
        ).scalars().first()

    if not user:
        user = User(
            email=email,
            name=name,
            mongo_id=mongo_uid,
        )
        session.add(user)
        await session.flush()
    else:
        if not user.mongo_id:
            user.mongo_id = mongo_uid
        if name and user.name != name:
            user.name = name
        user.updated_at = utc_now()
        await session.flush()

    pg_subject_id = None
    if payload.subject_name and payload.subject_name.strip():
        sub_name = payload.subject_name.strip()
        sub_stmt = select(Subject).where(
            and_(
                Subject.user_id == user.id,
                Subject.name == sub_name,
                Subject.archived_at.is_(None),
            )
        )
        subject = (await session.execute(sub_stmt)).scalar_one_or_none()
        if not subject:
            subject = Subject(
                user_id=user.id,
                name=sub_name,
                description=f"Synced from MongoDB subject {payload.mongo_subject_id or ''}".strip(),
            )
            session.add(subject)
            await session.flush()
        pg_subject_id = subject.id

    await session.commit()
    return UserSubjectSyncResponse(user_id=user.id, subject_id=pg_subject_id)

