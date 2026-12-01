"""Authenticated endpoints for serving visual assets and stored document files."""

import uuid

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db
from app.core.exceptions import EntityNotFoundError
from app.models.entities import Document, DocumentVersion, User, VisualAsset
from app.storage.local import storage_adapter

router = APIRouter(tags=["Visual Assets & Files"])


@router.get("/assets/{asset_id}")
async def get_visual_asset_content(
    asset_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Serve an extracted visual asset (page render, diagram, chart, figure) only to its owner."""
    asset = await session.get(VisualAsset, asset_id)
    if not asset or asset.user_id != user.id:
        raise EntityNotFoundError(f"Visual asset {asset_id} not found or access denied")

    doc = await session.get(Document, asset.document_id)
    if not doc or doc.user_id != user.id or doc.deleted_at is not None:
        raise EntityNotFoundError(f"Visual asset {asset_id} not found or access denied")

    try:
        raw_bytes = await storage_adapter.read_bytes(asset.storage_key)
    except FileNotFoundError:
        raise EntityNotFoundError("Visual asset binary not found in storage")

    return Response(
        content=raw_bytes,
        media_type=asset.mime_type or "image/png",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.get("/documents/{document_id}/download")
async def download_document_file(
    document_id: uuid.UUID,
    version_number: int | None = None,
    download: bool = False,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Serve original uploaded document bytes only to its authenticated owner."""
    doc = await session.get(Document, document_id)
    if not doc or doc.user_id != user.id or doc.deleted_at is not None:
        raise EntityNotFoundError(f"Document {document_id} not found or access denied")

    storage_key = doc.storage_key
    if version_number is not None:
        from sqlalchemy import and_, select

        ver = (
            await session.execute(
                select(DocumentVersion).where(
                    and_(
                        DocumentVersion.document_id == doc.id,
                        DocumentVersion.version_number == version_number,
                    )
                )
            )
        ).scalar_one_or_none()
        if not ver:
            raise EntityNotFoundError(f"Document version v{version_number} not found")
        storage_key = ver.storage_key

    try:
        raw_bytes = await storage_adapter.read_bytes(storage_key)
    except FileNotFoundError:
        raise EntityNotFoundError("Original document file not found in storage")

    safe_filename = (doc.original_filename or "document").replace('"', "").replace("\r", "").replace("\n", "")
    disp_type = "attachment" if download else "inline"
    return Response(
        content=raw_bytes,
        media_type=doc.mime_type or "application/octet-stream",
        headers={
            "Content-Disposition": f'{disp_type}; filename="{safe_filename}"',
            "Cache-Control": "private, max-age=3600",
        },
    )

