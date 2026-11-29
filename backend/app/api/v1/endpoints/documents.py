"""API endpoints for Document management, multimodal upload, and versioning."""

import uuid
from typing import Dict, List, Optional
from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Query, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db, get_request_ai_keys
from app.core.logging import logger
from app.core.sanitizer import sanitize_text
from app.ingestion.pipeline import create_document_with_upload, process_document_version
from app.models.entities import Document, DocumentVersion, User, VisualAsset
from app.schemas.domain import (
    DocumentCreate,
    DocumentRead,
    DocumentStatusRead,
    VisualAssetRead,
)
from app.services.persistence import DocumentPersistenceService
from app.storage.local import storage_adapter

router = APIRouter(prefix="/documents", tags=["Documents"])


@router.post("/{subject_id}/upload", response_model=DocumentRead, status_code=status.HTTP_201_CREATED)
async def upload_subject_document(
    subject_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    display_name: Optional[str] = Form(None),
    async_mode: Optional[bool] = Query(None),
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """Upload a subject document, extract text/OCR/visual assets, and index evidence."""
    file_bytes = await file.read()
    doc, version = await create_document_with_upload(
        session,
        user_id=user.id,
        filename=file.filename or "document.bin",
        file_bytes=file_bytes,
        document_scope="subject",
        subject_id=subject_id,
        display_name=display_name,
    )
    await session.commit()

    run_bg = async_mode if async_mode is not None else (len(file_bytes) > 1_500_000)
    if run_bg:
        background_tasks.add_task(
            process_document_version,
            version.id,
            gemini_api_key=ai_keys.get("gemini_api_key"),
            groq_api_key=ai_keys.get("groq_api_key"),
        )
    else:
        try:
            await process_document_version(
                version.id,
                session=session,
                gemini_api_key=ai_keys.get("gemini_api_key"),
                groq_api_key=ai_keys.get("groq_api_key"),
            )
            await session.commit()
        except Exception as proc_err:
            logger.error(f"Synchronous processing error for document {doc.id}: {proc_err}")
            await session.rollback()
            try:
                version = await session.get(DocumentVersion, version.id)
                doc = await session.get(Document, doc.id)
                if version:
                    version.processing_status = "failed"
                    version.processing_error = sanitize_text(str(proc_err))
                if doc:
                    doc.processing_status = "failed"
                    doc.processing_error = sanitize_text(str(proc_err))
                await session.commit()
            except Exception:
                await session.rollback()

    return await DocumentPersistenceService.get_document(
        session=session,
        user_id=user.id,
        document_id=doc.id,
    )


@router.post("/{subject_id}", response_model=DocumentRead, status_code=status.HTTP_201_CREATED)
async def register_document(
    subject_id: uuid.UUID,
    payload: DocumentCreate,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Register and create a new document record under a subject."""
    document = await DocumentPersistenceService.create_document(
        session=session,
        user_id=user.id,
        subject_id=subject_id,
        original_filename=payload.original_filename,
        display_name=payload.display_name,
        file_type=payload.file_type,
        mime_type=payload.mime_type,
        file_size_bytes=payload.file_size_bytes,
        storage_key=payload.storage_key,
        content_hash=payload.content_hash,
    )
    await session.commit()
    return await DocumentPersistenceService.get_document(
        session=session,
        user_id=user.id,
        document_id=document.id,
    )


@router.get("/{subject_id}", response_model=List[DocumentRead])
async def list_documents(
    subject_id: uuid.UUID,
    include_deleted: bool = False,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """List all documents in an authorized subject."""
    return await DocumentPersistenceService.list_documents(
        session=session,
        user_id=user.id,
        subject_id=subject_id,
        include_deleted=include_deleted,
    )


@router.get("/{subject_id}/{document_id}", response_model=DocumentRead)
async def get_document(
    subject_id: uuid.UUID,
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Retrieve document metadata and version history."""
    return await DocumentPersistenceService.get_document(
        session=session,
        user_id=user.id,
        document_id=document_id,
    )


@router.get("/{subject_id}/{document_id}/status", response_model=DocumentStatusRead)
async def get_document_status(
    subject_id: uuid.UUID,
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Get document ingestion and processing status."""
    doc = await DocumentPersistenceService.get_document(
        session=session,
        user_id=user.id,
        document_id=document_id,
    )
    return DocumentStatusRead(
        id=doc.id,
        processing_status=doc.processing_status,
        processing_error=doc.processing_error,
        updated_at=doc.updated_at,
    )


@router.post("/{subject_id}/{document_id}/retry", response_model=DocumentStatusRead)
async def retry_document_processing(
    subject_id: uuid.UUID,
    document_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """Safely reset and retry failed document processing."""
    doc = await DocumentPersistenceService.update_processing_status(
        session=session,
        user_id=user.id,
        document_id=document_id,
        status="queued",
        error=None,
    )
    await session.commit()

    active_ver = next(
        (v for v in doc.versions if v.version_number == doc.active_version_number),
        doc.versions[0] if doc.versions else None,
    )
    if active_ver and storage_adapter.exists(active_ver.storage_key):
        background_tasks.add_task(
            process_document_version,
            active_ver.id,
            gemini_api_key=ai_keys.get("gemini_api_key"),
            groq_api_key=ai_keys.get("groq_api_key"),
        )

    return DocumentStatusRead(
        id=doc.id,
        processing_status=doc.processing_status,
        processing_error=doc.processing_error,
        updated_at=doc.updated_at,
    )


@router.get("/{subject_id}/{document_id}/assets", response_model=List[VisualAssetRead])
async def list_document_visual_assets(
    subject_id: uuid.UUID,
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """List extracted visual assets for the active version of a subject document."""
    doc = await DocumentPersistenceService.get_document(
        session=session,
        user_id=user.id,
        document_id=document_id,
    )
    active_ver = next(
        (v for v in doc.versions if v.version_number == doc.active_version_number),
        doc.versions[0] if doc.versions else None,
    )
    if not active_ver:
        return []
    stmt = (
        select(VisualAsset)
        .where(VisualAsset.document_version_id == active_ver.id)
        .order_by(VisualAsset.page_number.asc().nulls_last(), VisualAsset.created_at.asc())
    )
    assets = list((await session.execute(stmt)).scalars().all())
    return [
        VisualAssetRead(
            id=a.id,
            document_id=a.document_id,
            document_version_id=a.document_version_id,
            document_filename=doc.original_filename,
            asset_type=a.asset_type,
            page_number=a.page_number,
            slide_number=a.slide_number,
            width=a.width,
            height=a.height,
            bounding_box=a.bounding_box,
            caption=a.caption,
            ocr_text=a.ocr_text,
            mime_type=a.mime_type,
            url=f"/api/v1/assets/{a.id}",
        )
        for a in assets
    ]


@router.delete("/{subject_id}/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_document(
    subject_id: uuid.UUID,
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Safely soft-delete a document."""
    await DocumentPersistenceService.delete_document(
        session=session,
        user_id=user.id,
        document_id=document_id,
        soft_delete=True,
    )
    await session.commit()
