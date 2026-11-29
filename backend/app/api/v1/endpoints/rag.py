"""API endpoint for Evidence-First Multimodal RAG Question Answering."""

from typing import Dict, Optional

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user, get_db, get_request_ai_keys
from app.core.exceptions import EntityNotFoundError, ValidationAppError
from app.models.entities import Document, Subject, User
from app.schemas.domain import (
    RAGQueryRequest,
    RAGQueryResponse,
    ValidatedCitationRead,
    VisualAssetRead,
)
from app.services.rag import rag_service

router = APIRouter(prefix="/rag", tags=["Evidence-First Multimodal RAG"])


@router.post("/query", response_model=RAGQueryResponse)
async def query_documents_grounded(
    payload: RAGQueryRequest,
    user: User = Depends(get_current_user),
    ai_keys: Dict[str, Optional[str]] = Depends(get_request_ai_keys),
    session: AsyncSession = Depends(get_db),
):
    """
    Execute an evidence-first multimodal RAG query over a user's subject documents
    or a specific research paper, returning strictly validated citations and visual assets.
    """
    query_text = (payload.query or "").strip()
    if not query_text:
        raise ValidationAppError("Query text cannot be empty")

    if payload.subject_id is not None:
        subj = await session.get(Subject, payload.subject_id)
        if not subj or subj.user_id != user.id:
            raise EntityNotFoundError(f"Subject {payload.subject_id} not found or access denied")

    if payload.document_id is not None:
        doc = await session.get(Document, payload.document_id)
        if not doc or doc.user_id != user.id or doc.deleted_at is not None:
            raise EntityNotFoundError(f"Document {payload.document_id} not found or access denied")

    result = await rag_service.answer_question(
        session,
        user_id=user.id,
        query=query_text,
        subject_id=payload.subject_id,
        document_id=payload.document_id,
        document_version_id=payload.document_version_id,
        conversation=payload.conversation,
        gemini_api_key=ai_keys.get("gemini_api_key"),
        groq_api_key=ai_keys.get("groq_api_key"),
    )

    return RAGQueryResponse(
        answer=result.answer,
        confidence=result.confidence,
        insufficient_evidence=result.insufficient_evidence,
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
            for c in result.citations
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
            for v in result.visual_assets
        ],
        rejected_citations=result.rejected_citations,
        provider=result.provider,
        model=result.model,
        is_visual_query=result.is_visual_query,
        explainable_citation=result.explainable_citation.to_dict() if result.explainable_citation else None,
    )

