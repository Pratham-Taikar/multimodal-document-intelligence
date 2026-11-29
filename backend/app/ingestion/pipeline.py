"""Asynchronous multimodal document ingestion, storage, OCR, and evidence indexing pipeline."""

import uuid
from pathlib import Path
from typing import Dict, List, Optional

import filetype
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import EntityNotFoundError, ValidationAppError
from app.core.logging import logger
from app.core.sanitizer import sanitize_null_bytes, sanitize_text
from app.db.session import async_session_factory
from app.models.entities import (
    Document,
    DocumentEvidence,
    DocumentVersion,
    StudyActivity,
    Subject,
    VisualAsset,
    utc_now,
)
from app.parsers.document_parser import ParsedDocumentResult, parse_document_bytes
from app.services.ai_cascade import ai_cascade
from app.services.embeddings import compute_local_embedding
from app.storage.local import storage_adapter

ALLOWED_EXTENSIONS = {
    ".pdf", ".docx", ".doc", ".pptx", ".ppt", ".txt", ".md", ".png", ".jpg", ".jpeg", ".webp"
}

MIME_MAP = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".doc": "application/msword",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".ppt": "application/vnd.ms-powerpoint",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


def validate_upload_file(filename: str, data: bytes) -> tuple[str, str]:
    """Validate file extension, byte size, and magic-byte signature."""
    if not filename:
        raise ValidationAppError("Filename is required")
    if not data:
        raise ValidationAppError("Uploaded file is empty")
    if len(data) > settings.MAX_UPLOAD_SIZE_BYTES:
        raise ValidationAppError(
            f"File exceeds maximum allowed size of {settings.MAX_UPLOAD_SIZE_BYTES // (1024 * 1024)} MB"
        )

    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise ValidationAppError(
            f"Unsupported file type '{ext}'. Allowed: PDF, DOCX, PPTX, TXT, MD, PNG, JPG, WEBP."
        )

    kind = filetype.guess(data[:4096])
    if ext == ".pdf":
        if not (data.lstrip().startswith(b"%PDF") or (kind and kind.mime == "application/pdf")):
            raise ValidationAppError("Invalid PDF file signature")
    elif ext in (".png", ".jpg", ".jpeg", ".webp"):
        if not kind or not kind.mime.startswith("image/"):
            raise ValidationAppError("Invalid image file signature")
    elif ext in (".docx", ".pptx"):
        # OOXML documents are ZIP containers (PK\x03\x04)
        if not (data.startswith(b"PK") or (kind and "zip" in kind.mime)):
            raise ValidationAppError(f"Invalid {ext.upper()} container signature")

    mime_type = kind.mime if kind else MIME_MAP.get(ext, "application/octet-stream")
    return ext.lstrip("."), mime_type


async def create_document_with_upload(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    filename: str,
    file_bytes: bytes,
    document_scope: str = "subject",
    subject_id: Optional[uuid.UUID] = None,
    display_name: Optional[str] = None,
) -> tuple[Document, DocumentVersion]:
    """Validate, store raw file bytes, and create Document + DocumentVersion v1."""
    if document_scope not in ("subject", "research"):
        raise ValidationAppError("document_scope must be 'subject' or 'research'")

    if document_scope == "subject":
        if not subject_id:
            raise ValidationAppError("subject_id is required for subject-scoped documents")
        subj = await session.get(Subject, subject_id)
        if not subj or subj.user_id != user_id:
            raise EntityNotFoundError(f"Subject {subject_id} not found or access denied")

    file_type, mime_type = validate_upload_file(filename, file_bytes)
    doc_id = uuid.uuid4()
    storage_key, content_hash = await storage_adapter.save_document_bytes(
        user_id=user_id,
        document_id=doc_id,
        version_number=1,
        filename=filename,
        data=file_bytes,
    )

    doc = Document(
        id=doc_id,
        user_id=user_id,
        subject_id=subject_id if document_scope == "subject" else None,
        document_scope=document_scope,
        original_filename=Path(filename).name,
        display_name=(display_name or Path(filename).name).strip(),
        file_type=file_type,
        mime_type=mime_type,
        file_size_bytes=len(file_bytes),
        content_hash=content_hash,
        storage_key=storage_key,
        active_version_number=1,
        processing_status="queued",
    )
    session.add(doc)
    await session.flush()

    version = DocumentVersion(
        document_id=doc.id,
        version_number=1,
        storage_key=storage_key,
        file_size_bytes=len(file_bytes),
        content_hash=content_hash,
        processing_status="queued",
    )
    session.add(version)
    await session.flush()

    activity = StudyActivity(
        user_id=user_id,
        subject_id=doc.subject_id,
        document_id=doc.id,
        activity_type="document_uploaded",
        occurred_at=utc_now(),
        metadata_={"scope": document_scope, "filename": doc.original_filename, "version": 1},
    )
    session.add(activity)
    await session.flush()
    return doc, version


async def add_document_version_with_upload(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    document_id: uuid.UUID,
    filename: str,
    file_bytes: bytes,
) -> tuple[Document, DocumentVersion]:
    """Add a new version to an existing document while preserving previous versions & analyses."""
    doc = await session.get(Document, document_id)
    if not doc or doc.user_id != user_id or doc.deleted_at is not None:
        raise EntityNotFoundError(f"Document {document_id} not found or access denied")

    file_type, mime_type = validate_upload_file(filename, file_bytes)
    max_ver_stmt = select(func.coalesce(func.max(DocumentVersion.version_number), 0)).where(
        DocumentVersion.document_id == doc.id
    )
    next_version = int((await session.execute(max_ver_stmt)).scalar() or 0) + 1

    storage_key, content_hash = await storage_adapter.save_document_bytes(
        user_id=user_id,
        document_id=doc.id,
        version_number=next_version,
        filename=filename,
        data=file_bytes,
    )

    version = DocumentVersion(
        document_id=doc.id,
        version_number=next_version,
        storage_key=storage_key,
        file_size_bytes=len(file_bytes),
        content_hash=content_hash,
        processing_status="queued",
    )
    session.add(version)

    doc.original_filename = Path(filename).name
    doc.display_name = Path(filename).name
    doc.file_type = file_type
    doc.mime_type = mime_type
    doc.file_size_bytes = len(file_bytes)
    doc.content_hash = content_hash
    doc.storage_key = storage_key
    doc.active_version_number = next_version
    doc.processing_status = "queued"
    doc.processing_error = None
    doc.updated_at = utc_now()

    await session.flush()
    return doc, version


async def _enrich_visual_with_vision_ai(
    filename: str,
    asset_bytes: bytes,
    mime_type: str,
    gemini_api_key: Optional[str] = None,
    groq_api_key: Optional[str] = None,
) -> Optional[str]:
    """Optional cloud/vision AI visual summary for standalone images or diagrams with minimal OCR text."""
    prompt = (
        f'Describe the academic visual, diagram, chart, or handwritten notes in "{filename}" accurately.\n'
        "1. Visual type (diagram, flowchart, graph, table, equation, notes photo).\n"
        "2. All visible labels, nodes, axes, values, or entities.\n"
        "3. Relationships, flow direction, and key concepts.\n"
        "Be strictly faithful to what is visible; do not invent unshown details."
    )
    try:
        resp = await ai_cascade.generate(
            prompt,
            images=[{"mime_type": mime_type, "data": asset_bytes}],
            gemini_api_key=gemini_api_key,
            groq_api_key=groq_api_key,
            timeout_seconds=25.0,
        )
        return resp.text or None
    except Exception as exc:
        logger.debug(f"Vision AI enrichment skipped for {filename}: {exc}")
        return None


async def process_document_version(
    version_id: uuid.UUID,
    *,
    session: Optional[AsyncSession] = None,
    gemini_api_key: Optional[str] = None,
    groq_api_key: Optional[str] = None,
    enable_vision_enrichment: bool = True,
) -> DocumentVersion:
    """
    Execute parsing, OCR, visual asset storage, and evidence chunk indexing
    for a DocumentVersion. Safe to run in a FastAPI BackgroundTask or inline.
    """
    owns_session = session is None
    if owns_session:
        async with async_session_factory() as own_session:
            return await _process_version_in_session(
                own_session,
                version_id,
                commit_each_stage=True,
                gemini_api_key=gemini_api_key,
                groq_api_key=groq_api_key,
                enable_vision_enrichment=enable_vision_enrichment,
            )
    return await _process_version_in_session(
        session,
        version_id,
        commit_each_stage=False,
        gemini_api_key=gemini_api_key,
        groq_api_key=groq_api_key,
        enable_vision_enrichment=enable_vision_enrichment,
    )


async def _process_version_in_session(
    session: AsyncSession,
    version_id: uuid.UUID,
    *,
    commit_each_stage: bool,
    gemini_api_key: Optional[str],
    groq_api_key: Optional[str],
    enable_vision_enrichment: bool,
) -> DocumentVersion:
    version = await session.get(DocumentVersion, version_id)
    if not version:
        raise EntityNotFoundError(f"DocumentVersion {version_id} not found")

    doc = await session.get(Document, version.document_id)
    if not doc:
        raise EntityNotFoundError(f"Document {version.document_id} not found")

    savepoint = await session.begin_nested() if not commit_each_stage else None
    try:
        version.processing_status = "processing"
        version.processing_error = None
        doc.processing_status = "processing"
        doc.processing_error = None
        doc.updated_at = utc_now()
        await session.flush()
        if commit_each_stage:
            await session.commit()

        raw_bytes = await storage_adapter.read_bytes(version.storage_key)
        parsed: ParsedDocumentResult = await parse_document_bytes(
            raw_bytes,
            filename=doc.original_filename,
            file_type=doc.file_type,
            mime_type=doc.mime_type,
        )

        # Clean any previous evidence/assets for this version (safe idempotent retry)
        await session.execute(
            delete(DocumentEvidence).where(DocumentEvidence.document_version_id == version.id)
        )
        await session.execute(
            delete(VisualAsset).where(VisualAsset.document_version_id == version.id)
        )
        await session.flush()

        # Persist extracted visual assets
        ref_to_asset: Dict[str, VisualAsset] = {}
        for idx, va in enumerate(parsed.visual_assets):
            ext = "png" if va.mime_type == "image/png" else Path(doc.original_filename).suffix.lstrip(".") or "png"
            asset_key, asset_hash = await storage_adapter.save_visual_asset_bytes(
                user_id=doc.user_id,
                document_id=doc.id,
                version_number=version.version_number,
                asset_filename=f"{va.ref_id}_{idx + 1}.{ext}",
                data=va.data,
            )
            asset_row = VisualAsset(
                user_id=doc.user_id,
                document_id=doc.id,
                document_version_id=version.id,
                page_number=va.page_number,
                slide_number=va.slide_number,
                asset_type=sanitize_text(va.asset_type),
                storage_key=sanitize_text(asset_key),
                mime_type=sanitize_text(va.mime_type),
                width=va.width,
                height=va.height,
                content_hash=sanitize_text(asset_hash),
                bounding_box=sanitize_null_bytes(va.bounding_box),
                caption=sanitize_text(va.caption) if va.caption else None,
                ocr_text=sanitize_text(va.ocr_text) if va.ocr_text else None,
                asset_metadata=sanitize_null_bytes(va.asset_metadata),
            )
            session.add(asset_row)
            await session.flush()
            ref_to_asset[va.ref_id] = asset_row

        # Persist evidence chunks with embeddings and visual asset links
        chunk_idx_counter = 0
        for ch in parsed.chunks:
            linked_asset = ref_to_asset.get(ch.visual_asset_ref) if ch.visual_asset_ref else None
            safe_content = sanitize_text(ch.content)
            emb = compute_local_embedding(safe_content)
            ev = DocumentEvidence(
                document_version_id=version.id,
                visual_asset_id=linked_asset.id if linked_asset else None,
                chunk_index=ch.chunk_index,
                page_number=ch.page_number,
                slide_number=ch.slide_number,
                element_id=sanitize_text(ch.element_id) if ch.element_id else None,
                element_type=sanitize_text(ch.element_type),
                source_origin=sanitize_text(ch.source_origin),
                confidence_score=ch.confidence_score,
                content=safe_content,
                bounding_box=sanitize_null_bytes(ch.bounding_box),
                parser_metadata=sanitize_null_bytes(ch.parser_metadata),
                embedding_vector=emb,
            )
            session.add(ev)
            chunk_idx_counter = max(chunk_idx_counter, ch.chunk_index + 1)

        # Optional Vision AI description for standalone uploaded images or diagrams
        if enable_vision_enrichment and doc.file_type.lower() in ("png", "jpg", "jpeg", "webp"):
            vision_desc = await _enrich_visual_with_vision_ai(
                doc.original_filename,
                raw_bytes,
                doc.mime_type,
                gemini_api_key=gemini_api_key,
                groq_api_key=groq_api_key,
            )
            if vision_desc:
                safe_vision = sanitize_text(vision_desc)
                linked_asset = next(iter(ref_to_asset.values()), None)
                ev = DocumentEvidence(
                    document_version_id=version.id,
                    visual_asset_id=linked_asset.id if linked_asset else None,
                    chunk_index=chunk_idx_counter,
                    page_number=1,
                    element_id="vision_summary_1",
                    element_type="diagram",
                    source_origin="vision",
                    confidence_score=0.9,
                    content=safe_vision,
                    bounding_box={"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0, "normalized": True},
                    parser_metadata={"filename": doc.original_filename, "vision_enriched": True},
                    embedding_vector=compute_local_embedding(safe_vision),
                )
                session.add(ev)

        if not parsed.chunks and not ref_to_asset:
            raise ValueError("No readable text or visual content could be extracted from the document.")

        version.page_count = parsed.page_count
        version.extraction_metadata = sanitize_null_bytes(parsed.extraction_metadata)
        version.processing_status = "completed"
        version.processing_error = None

        if version.version_number == doc.active_version_number:
            doc.processing_status = "completed"
            doc.processing_error = None
            doc.updated_at = utc_now()

        await session.flush()
        if savepoint is not None and savepoint.is_active:
            await savepoint.commit()
        if commit_each_stage:
            await session.commit()
        return version

    except Exception as exc:
        logger.error(f"Document processing failed for version {version_id}: {exc}", exc_info=True)
        safe_err = sanitize_text(str(exc))
        # 1. Guarantee session returns to a clean, non-aborted transaction state
        if commit_each_stage:
            await session.rollback()
        else:
            if savepoint is not None:
                try:
                    if savepoint.is_active:
                        await savepoint.rollback()
                    else:
                        await session.rollback()
                except Exception:
                    await session.rollback()
            else:
                await session.rollback()

        # 2. In a clean transaction, persist the failure status so the session remains valid
        try:
            version = await session.get(DocumentVersion, version_id)
            doc = await session.get(Document, version.document_id) if version else None
            if version:
                version.processing_status = "failed"
                version.processing_error = safe_err
            if doc:
                doc.processing_status = "failed"
                doc.processing_error = safe_err
                doc.updated_at = utc_now()
            if commit_each_stage:
                await session.commit()
            else:
                await session.flush()
        except Exception as record_err:
            logger.error(f"Failed to record failure status for version {version_id}: {record_err}")
            await session.rollback()

        return version

