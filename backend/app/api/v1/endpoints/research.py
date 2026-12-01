"""API endpoints for Global Research Studio (subject-independent paper library & analyses)."""

import uuid
from typing import Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, Query, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db, get_request_ai_keys
from app.core.logging import logger
from app.core.sanitizer import sanitize_text
from app.ingestion.pipeline import (
    add_document_version_with_upload,
    create_document_with_upload,
    process_document_version,
)
from app.models.entities import Document, DocumentVersion, User
from app.schemas.domain import (
    DocumentRead,
    DocumentStatusRead,
    RAGQueryResponse,
    ResearchAnalysisRead,
    ResearchAnalysisRequest,
    ResearchPaperDetailRead,
    ResearchPaperSummaryRead,
    ResearchQACreateRequest,
    ResearchQAMessageRead,
    ResearchQATurnResponse,
    ValidatedCitationRead,
    VisualAssetRead,
)
from app.services.research import research_service

router = APIRouter(prefix="/research", tags=["Global Research Studio"])


def _to_visual_read(asset, filename: str) -> VisualAssetRead:
    return VisualAssetRead(
        id=asset.id,
        document_id=asset.document_id,
        document_version_id=asset.document_version_id,
        document_filename=filename,
        asset_type=asset.asset_type,
        page_number=asset.page_number,
        slide_number=asset.slide_number,
        width=asset.width,
        height=asset.height,
        bounding_box=asset.bounding_box,
        caption=asset.caption,
        ocr_text=asset.ocr_text,
        mime_type=asset.mime_type,
        url=f"/api/v1/assets/{asset.id}",
    )


def _to_analysis_read(
    analysis,
    *,
    was_cached: bool = False,
    citations: Optional[List] = None,
    visual_assets: Optional[List] = None,
) -> ResearchAnalysisRead:
    return ResearchAnalysisRead(
        id=analysis.id,
        user_id=analysis.user_id,
        document_id=analysis.document_id,
        document_version_id=analysis.document_version_id,
        resource_id=analysis.resource_id,
        analysis_mode=analysis.analysis_mode,
        revision_number=analysis.revision_number,
        status=analysis.status,
        content=analysis.content,
        model_provider=analysis.model_provider,
        model_name=analysis.model_name,
        error_message=analysis.error_message,
        created_at=analysis.created_at,
        completed_at=analysis.completed_at,
        was_cached=was_cached,
        citations=[
            ValidatedCitationRead(
                evidence_id=c.evidence_id,
                document_id=c.document_id,
                document_version_id=c.document_version_id,
                filename=c.filename,
                page_number=c.page_number,
                slide_number=c.slide_number,
                element_id=c.element_id,
                element_type=c.element_type,
                source_origin=c.source_origin,
                bounding_box=c.bounding_box,
                excerpt=c.excerpt,
                score=c.score,
                visual_asset_id=c.visual_asset_id,
                visual_asset_url=c.visual_asset_url,
                citation_tag=c.citation_tag,
                validation_status=c.validation_status,
            )
            for c in (citations or [])
        ],
        visual_assets=[
            VisualAssetRead(
                id=v.asset_id,
                document_id=v.document_id,
                document_version_id=v.document_version_id,
                document_filename=v.document_filename,
                asset_type=v.asset_type,
                page_number=v.page_number,
                slide_number=v.slide_number,
                width=v.width,
                height=v.height,
                bounding_box=v.bounding_box,
                caption=v.caption,
                ocr_text=v.ocr_text,
                mime_type=v.mime_type,
                url=v.url,
            )
            for v in (visual_assets or [])
        ],
    )


@router.post("/papers/upload", response_model=DocumentRead, status_code=status.HTTP_201_CREATED)
async def upload_research_paper(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    display_name: Optional[str] = Form(None),
    async_mode: Optional[bool] = Query(None, description="Run OCR/parsing asynchronously in background"),
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """Upload a global research paper independent of any subject workspace."""
    file_bytes = await file.read()
    doc, version = await create_document_with_upload(
        session,
        user_id=user.id,
        filename=file.filename or "research_paper.pdf",
        file_bytes=file_bytes,
        document_scope="research",
        subject_id=None,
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
            logger.error(f"Synchronous processing error for research paper {doc.id}: {proc_err}")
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

    doc_loaded, _, _ = await research_service.get_paper(session, user.id, doc.id)
    return doc_loaded


@router.get("/papers", response_model=List[ResearchPaperSummaryRead])
async def list_research_papers(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """List all research papers belonging to the authenticated user."""
    rows = await research_service.list_papers(session, user.id)
    return [
        ResearchPaperSummaryRead(
            document=row["document"],
            version_count=row["version_count"],
            analysis_count=row["analysis_count"],
        )
        for row in rows
    ]


@router.get("/papers/{document_id}", response_model=ResearchPaperDetailRead)
async def get_research_paper(
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Open an individual research paper with version history, assets, and past analyses."""
    doc, assets, ev_count = await research_service.get_paper(session, user.id, document_id)
    analyses = await research_service.list_analyses(session, user.id, document_id)
    return ResearchPaperDetailRead(
        document=doc,
        evidence_count=ev_count,
        visual_assets=[_to_visual_read(a, doc.original_filename) for a in assets],
        analyses=[_to_analysis_read(a) for a in analyses],
    )


@router.post("/papers/{document_id}/versions", response_model=DocumentRead, status_code=status.HTTP_201_CREATED)
async def upload_research_paper_version(
    document_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    async_mode: Optional[bool] = Query(None),
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """Upload a new version of an existing research paper without overwriting historical analyses."""
    file_bytes = await file.read()
    doc, version = await add_document_version_with_upload(
        session,
        user_id=user.id,
        document_id=document_id,
        filename=file.filename or "research_paper.pdf",
        file_bytes=file_bytes,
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
            logger.error(f"Synchronous processing error for research paper {doc.id}: {proc_err}")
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

    doc_loaded, _, _ = await research_service.get_paper(session, user.id, doc.id)
    return doc_loaded


@router.post("/papers/{document_id}/retry", response_model=DocumentStatusRead)
async def retry_research_paper_processing(
    document_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    async_mode: bool = Query(True),
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """Safely retry processing for a failed or stalled research paper."""
    doc, version = await research_service.retry_paper_processing(session, user.id, document_id)
    await session.commit()

    if async_mode:
        background_tasks.add_task(
            process_document_version,
            version.id,
            gemini_api_key=ai_keys.get("gemini_api_key"),
            groq_api_key=ai_keys.get("groq_api_key"),
        )
    else:
        await process_document_version(
            version.id,
            session=session,
            gemini_api_key=ai_keys.get("gemini_api_key"),
            groq_api_key=ai_keys.get("groq_api_key"),
        )
        await session.commit()
        doc = await session.get(Document, doc.id)

    return DocumentStatusRead(
        id=doc.id,
        processing_status=doc.processing_status,
        processing_error=doc.processing_error,
        updated_at=doc.updated_at,
    )


@router.delete("/papers/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_research_paper(
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Soft-delete a user's research paper."""
    await research_service.delete_paper(session, user.id, document_id)
    await session.commit()


@router.post("/papers/{document_id}/analyses", response_model=ResearchAnalysisRead)
async def run_or_reopen_research_analysis(
    document_id: uuid.UUID,
    payload: ResearchAnalysisRequest,
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """
    Reopen an existing completed analysis for the active version & mode, or generate
    and persist a new revision when none exists or force_regenerate=True.
    """
    analysis, citations, visuals, was_cached = await research_service.run_or_reopen_analysis(
        session,
        user_id=user.id,
        document_id=document_id,
        analysis_mode=payload.analysis_mode,
        force_regenerate=payload.force_regenerate,
        document_version_id=payload.document_version_id,
        gemini_api_key=ai_keys.get("gemini_api_key"),
        groq_api_key=ai_keys.get("groq_api_key"),
    )
    await session.commit()
    return _to_analysis_read(analysis, was_cached=was_cached, citations=citations, visual_assets=visuals)


@router.get("/papers/{document_id}/analyses", response_model=List[ResearchAnalysisRead])
async def list_paper_analyses(
    document_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """List persisted analysis revisions for a research paper."""
    analyses = await research_service.list_analyses(session, user.id, document_id)
    return [_to_analysis_read(a) for a in analyses]


@router.get("/analyses/{analysis_id}", response_model=ResearchAnalysisRead)
async def reopen_research_analysis(
    analysis_id: uuid.UUID,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Reopen a specific persisted research analysis record with its source citations."""
    analysis, _, evs = await research_service.get_analysis(session, user.id, analysis_id, record_view=True)
    doc, assets, _ = await research_service.get_paper(session, user.id, analysis.document_id)
    citations = research_service._citations_from_evidence(doc, evs, assets)
    visuals = research_service._visual_dtos_from_assets(doc, assets[:4])
    await session.commit()
    return _to_analysis_read(analysis, was_cached=True, citations=citations, visual_assets=visuals)


@router.get("/papers/{document_id}/qa", response_model=List[ResearchQAMessageRead])
async def get_research_qa_history(
    document_id: uuid.UUID,
    version_id: Optional[uuid.UUID] = Query(None),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """List persisted Q&A history strictly scoped to (user, document, version)."""
    msgs = await research_service.list_qa_messages(
        session,
        user_id=user.id,
        document_id=document_id,
        document_version_id=version_id,
    )
    return msgs


@router.post("/papers/{document_id}/qa", response_model=ResearchQATurnResponse)
async def post_research_qa_turn(
    document_id: uuid.UUID,
    payload: ResearchQACreateRequest,
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """Answer and persist a Visual Q&A turn for a research paper version."""
    user_msg, assistant_msg, rag_res = await research_service.create_qa_turn(
        session,
        user_id=user.id,
        document_id=document_id,
        query=payload.query,
        document_version_id=payload.document_version_id,
        conversation=payload.conversation,
        gemini_api_key=ai_keys.get("gemini_api_key"),
        groq_api_key=ai_keys.get("groq_api_key"),
    )
    rag_resp = RAGQueryResponse(
        answer=rag_res.answer,
        confidence=rag_res.confidence,
        insufficient_evidence=rag_res.insufficient_evidence,
        citations=[
            ValidatedCitationRead(
                evidence_id=c.evidence_id,
                document_id=c.document_id,
                document_version_id=c.document_version_id,
                filename=c.filename,
                page_number=c.page_number,
                slide_number=c.slide_number,
                element_id=c.element_id,
                element_type=c.element_type,
                source_origin=c.source_origin,
                bounding_box=c.bounding_box,
                excerpt=c.excerpt,
                score=c.score,
                visual_asset_id=c.visual_asset_id,
                visual_asset_url=c.visual_asset_url,
                citation_tag=c.citation_tag,
                validation_status=c.validation_status,
            )
            for c in rag_res.citations
        ],
        visual_assets=[
            VisualAssetRead(
                id=v.asset_id,
                document_id=v.document_id,
                document_version_id=v.document_version_id,
                document_filename=v.document_filename,
                asset_type=v.asset_type,
                page_number=v.page_number,
                slide_number=v.slide_number,
                width=v.width,
                height=v.height,
                bounding_box=v.bounding_box,
                caption=v.caption,
                ocr_text=v.ocr_text,
                mime_type=v.mime_type,
                url=v.url,
            )
            for v in rag_res.visual_assets
        ],
        rejected_citations=rag_res.rejected_citations,
        provider=rag_res.provider,
        model=rag_res.model,
        is_visual_query=rag_res.is_visual_query,
        explainable_citation=(
            rag_res.explainable_citation.to_dict()
            if hasattr(rag_res.explainable_citation, "to_dict")
            else rag_res.explainable_citation
        ),
    )
    return ResearchQATurnResponse(
        user_message=user_msg,
        assistant_message=assistant_msg,
        rag_result=rag_resp,
    )


@router.delete("/papers/{document_id}/qa")
async def delete_research_qa_history(
    document_id: uuid.UUID,
    version_id: Optional[uuid.UUID] = Query(None),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_db),
):
    """Clear persisted Q&A history for the active (user, document, version)."""
    deleted = await research_service.clear_qa_messages(
        session,
        user_id=user.id,
        document_id=document_id,
        document_version_id=version_id,
    )
    return {"deleted": deleted}

