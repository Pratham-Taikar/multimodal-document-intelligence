"""Global Research Studio persistence, versioning, and grounded analysis service."""

import uuid
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import and_, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import EntityNotFoundError, ValidationAppError
from app.core.logging import logger
from app.models.entities import (
    Document,
    DocumentEvidence,
    DocumentVersion,
    LearningResource,
    ResearchAnalysis,
    ResourceSourceAssociation,
    StudyActivity,
    VisualAsset,
    utc_now,
)
from app.services.ai_cascade import ai_cascade
from app.services.diagrams import extract_mermaid_blocks, sanitize_mermaid_source
from app.services.rag import ValidatedCitation, validate_and_bind_citations
from app.services.retrieval import RetrievedEvidence, RetrievedVisualAsset
from app.storage.local import storage_adapter

VALID_RESEARCH_MODES = {"breakdown", "methodology", "critique", "citations"}

_MODE_PROMPTS = {
    "breakdown": (
        "Perform a RIGOROUS, COMPREHENSIVE ACADEMIC BREAKDOWN of this paper across these 9 EXACT SECTIONS:\n\n"
        "### 1. Paper Overview\n"
        "- Title, authors, publication venue/year (if present in evidence), core scientific domain\n\n"
        "### 2. Abstract in Simple Terms\n"
        "- Clear, accessible, non-specialist explanation of the paper's essence\n\n"
        "### 3. Research Problem\n"
        "- Exact technical challenge, bottleneck, or open question addressed\n\n"
        "### 4. Research Objectives\n"
        "- Primary research goals, hypotheses, and intended contributions\n\n"
        "### 5. Proposed Methodology\n"
        "- High-level conceptual architecture, framework, and workflow\n\n"
        "### 6. Experimental Setup\n"
        "- Datasets, benchmark baselines, evaluation metrics, compute/environment\n\n"
        "### 7. Results and Findings\n"
        "- Key empirical and quantitative results, performance comparisons against baselines\n\n"
        "### 8. Limitations\n"
        "- Assumptions, constraints, failure modes, and unaddressed questions\n\n"
        "### 9. Key Takeaways\n"
        "- Core insights and practical takeaways for researchers/engineers\n\n"
        "CRITICAL: Ground every section strictly in the provided [EV-k] evidence. If any detail (e.g., compute, dataset split, baseline) is not stated in the paper, explicitly write 'Not stated in paper'. Never invent or extrapolate missing facts."
    ),
    "methodology": (
        "Perform a METHODOLOGICAL & ARCHITECTURAL DEEP-DIVE across these EXACT SECTIONS:\n\n"
        "### 1. Problem Formulation\n"
        "- Formal mathematical definition, objective function, and theoretical framing\n\n"
        "### 2. Input and Output Specifications\n"
        "- Exact input representations, dimensions, tensor/data formats, and output predictions\n\n"
        "### 3. Step-by-Step Execution Workflow\n"
        "- Numbered chronological execution procedure from raw input to output\n\n"
        "### 4. Theoretical & Mathematical Foundations\n"
        "- Core equations, loss formulations, and mathematical derivations in clean notation\n\n"
        "### 5. Architecture Components & Data Flow\n"
        "- Sub-module breakdown, internal layer transformations, and control flow\n\n"
        "### 6. Computational Complexity\n"
        "- Theoretical time/space complexity (state 'Not stated in paper' if absent)\n\n"
        "### 7. Architecture Pipeline Diagram\n"
        "- A clean, valid Mermaid diagram showing the complete workflow:\n"
        "```mermaid\n"
        "flowchart TD\n"
        '  Input["Input Data"] --> Proc["Core Processing Module"]\n'
        '  Proc --> Out["Final Output"]\n'
        "```\n"
        "CRITICAL MERMAID RULES: Short alphanumeric node IDs (A, B, C, N1, N2, Step1), double-quoted labels A[\"Text\"], no single quotes inside brackets, start line 1 with flowchart TD/LR."
    ),
    "critique": (
        "Perform a PEER-REVIEW CRITIQUE from an Area Chair / Senior Reviewer perspective across these EXACT SECTIONS:\n\n"
        "### 1. Summary of Contribution\n"
        "- Concise, objective statement of the paper's core claims and contributions\n\n"
        "### 2. Key Strengths\n"
        "- Originality, technical depth, empirical rigor, and clarity of presentation\n\n"
        "### 3. Methodological Concerns\n"
        "- Theoretical gaps, unverified assumptions, or potential flaws in reasoning\n\n"
        "### 4. Experimental Concerns\n"
        "- Benchmark selection, baseline fairness, statistical significance, and missing ablations\n\n"
        "### 5. Reproducibility Assessment\n"
        "- Code/data availability, hyperparameter clarity, and evaluation protocol reproducibility\n\n"
        "### 6. Threats to Validity\n"
        "- Internal validity (experimental confounds) and external validity (generalizability)\n\n"
        "### 7. Targeted Questions for Authors\n"
        "- 3-5 sharp, constructive technical questions for the rebuttal / author response\n\n"
        "### 8. Reviewer Recommendation & Rationale\n"
        "- Final verdict (Strong Accept / Accept / Weak Accept / Borderline / Reject) with clear justification\n\n"
        "CRITICAL: Maintain a rigorous distinction between author claims vs. objective analytical critique."
    ),
    "citations": (
        "Generate ACCURATE BIBLIOGRAPHY & CITATION EXPORTS based strictly on the paper evidence across these EXACT SECTIONS:\n\n"
        "### 1. BibTeX Entry\n"
        "Provide a clean, standard BibTeX block:\n"
        "```bibtex\n"
        "@article{key,\n"
        "  title = {...},\n"
        "  author = {...},\n"
        "  journal = {...},\n"
        "  year = {...}\n"
        "}\n"
        "```\n\n"
        "### 2. Standard Academic Formats\n"
        "- **APA 7th Edition:** Author(s). (Year). Title. Journal...\n"
        "- **IEEE Format:** Author(s), \"Title,\" Journal...\n"
        "- **MLA 9th Edition:** Author(s). \"Title.\" Journal...\n\n"
        "### 3. Metadata Verification & Completeness\n"
        "- Explicitly list verified metadata fields extracted from evidence versus any missing fields.\n"
        "- If any standard fields (e.g. DOI, Volume, Pages, Venue) are not found in the paper evidence, state: 'Warning: The following fields are not stated in the paper evidence: [list of missing fields].'\n\n"
        "CRITICAL: NEVER fabricate author names, publication venues, or DOIs not present in the evidence."
    ),
}


class ResearchStudioService:
    """User-centric Global Research Studio service independent of subject workspaces."""

    @staticmethod
    async def list_papers(session: AsyncSession, user_id: uuid.UUID) -> List[Dict[str, Any]]:
        stmt = (
            select(Document)
            .where(
                and_(
                    Document.user_id == user_id,
                    Document.document_scope == "research",
                    Document.deleted_at.is_(None),
                )
            )
            .options(selectinload(Document.versions), selectinload(Document.research_analyses))
            .order_by(Document.updated_at.desc())
        )
        docs = list((await session.execute(stmt)).scalars().all())
        items: List[Dict[str, Any]] = []
        for d in docs:
            completed_analyses = [a for a in d.research_analyses if a.status == "completed"]
            items.append(
                {
                    "document": d,
                    "version_count": len(d.versions),
                    "analysis_count": len(completed_analyses),
                }
            )
        return items

    @staticmethod
    async def get_paper(
        session: AsyncSession,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
    ) -> Tuple[Document, List[VisualAsset], int]:
        stmt = (
            select(Document)
            .where(
                and_(
                    Document.id == document_id,
                    Document.user_id == user_id,
                    Document.document_scope == "research",
                    Document.deleted_at.is_(None),
                )
            )
            .options(
                selectinload(Document.versions),
                selectinload(Document.research_analyses),
            )
        )
        doc = (await session.execute(stmt)).scalar_one_or_none()
        if not doc:
            raise EntityNotFoundError(f"Research paper {document_id} not found or access denied")

        active_ver = next(
            (v for v in doc.versions if v.version_number == doc.active_version_number),
            doc.versions[0] if doc.versions else None,
        )
        assets: List[VisualAsset] = []
        evidence_count = 0
        if active_ver:
            va_stmt = (
                select(VisualAsset)
                .where(VisualAsset.document_version_id == active_ver.id)
                .order_by(VisualAsset.page_number.asc().nulls_last(), VisualAsset.created_at.asc())
            )
            assets = list((await session.execute(va_stmt)).scalars().all())
            ev_count_stmt = select(func.count(DocumentEvidence.id)).where(
                DocumentEvidence.document_version_id == active_ver.id
            )
            evidence_count = int((await session.execute(ev_count_stmt)).scalar() or 0)

        return doc, assets, evidence_count

    @staticmethod
    async def delete_paper(
        session: AsyncSession,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
    ) -> None:
        doc = (
            await session.execute(
                select(Document).where(
                    and_(
                        Document.id == document_id,
                        Document.user_id == user_id,
                        Document.document_scope == "research",
                        Document.deleted_at.is_(None),
                    )
                )
            )
        ).scalar_one_or_none()
        if not doc:
            raise EntityNotFoundError(f"Research paper {document_id} not found or access denied")

        doc.deleted_at = utc_now()
        doc.updated_at = utc_now()
        await session.flush()

    @staticmethod
    async def retry_paper_processing(
        session: AsyncSession,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
    ) -> tuple[Document, DocumentVersion]:
        doc, _, _ = await ResearchStudioService.get_paper(session, user_id, document_id)
        active_ver = next(
            (v for v in doc.versions if v.version_number == doc.active_version_number),
            doc.versions[0] if doc.versions else None,
        )
        if not active_ver:
            raise ValidationAppError("No document version available to retry")

        doc.processing_status = "queued"
        doc.processing_error = None
        doc.updated_at = utc_now()
        active_ver.processing_status = "queued"
        active_ver.processing_error = None

        session.add(
            StudyActivity(
                user_id=user_id,
                subject_id=None,
                document_id=doc.id,
                activity_type="document_retried",
                occurred_at=utc_now(),
                metadata_={"version_number": active_ver.version_number},
            )
        )
        await session.flush()
        return doc, active_ver

    @staticmethod
    async def list_analyses(
        session: AsyncSession,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
    ) -> List[ResearchAnalysis]:
        await ResearchStudioService.get_paper(session, user_id, document_id)
        stmt = (
            select(ResearchAnalysis)
            .where(
                and_(
                    ResearchAnalysis.user_id == user_id,
                    ResearchAnalysis.document_id == document_id,
                )
            )
            .order_by(ResearchAnalysis.created_at.desc())
        )
        return list((await session.execute(stmt)).scalars().all())

    @staticmethod
    async def get_analysis(
        session: AsyncSession,
        user_id: uuid.UUID,
        analysis_id: uuid.UUID,
        record_view: bool = True,
    ) -> tuple[ResearchAnalysis, List[ResourceSourceAssociation], List[DocumentEvidence]]:
        stmt = select(ResearchAnalysis).where(
            and_(ResearchAnalysis.id == analysis_id, ResearchAnalysis.user_id == user_id)
        )
        analysis = (await session.execute(stmt)).scalar_one_or_none()
        if not analysis:
            raise EntityNotFoundError(f"Research analysis {analysis_id} not found or access denied")

        if record_view:
            resource = await session.get(LearningResource, analysis.resource_id)
            if resource:
                resource.view_count += 1
                resource.last_viewed_at = utc_now()

        assoc_stmt = select(ResourceSourceAssociation).where(
            ResourceSourceAssociation.resource_id == analysis.resource_id
        )
        assocs = list((await session.execute(assoc_stmt)).scalars().all())

        ev_ids = [a.evidence_id for a in assocs if a.evidence_id]
        evidences: List[DocumentEvidence] = []
        if ev_ids:
            ev_stmt = select(DocumentEvidence).where(DocumentEvidence.id.in_(ev_ids))
            ev_map = {e.id: e for e in (await session.execute(ev_stmt)).scalars().all()}
            evidences = [ev_map[eid] for eid in ev_ids if eid in ev_map]

        await session.flush()
        return analysis, assocs, evidences

    @staticmethod
    async def run_or_reopen_analysis(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        analysis_mode: str = "breakdown",
        force_regenerate: bool = False,
        document_version_id: Optional[uuid.UUID] = None,
        gemini_api_key: Optional[str] = None,
        groq_api_key: Optional[str] = None,
    ) -> tuple[ResearchAnalysis, List[ValidatedCitation], List[RetrievedVisualAsset], bool]:
        """
        Reopen an existing completed analysis for (document, version, mode) when
        force_regenerate is False; otherwise generate & persist a new revision while
        preserving all prior revisions.
        Returns: (analysis, citations, visual_assets, was_cached)
        """
        if analysis_mode not in VALID_RESEARCH_MODES:
            raise ValidationAppError(
                f"Invalid analysis mode '{analysis_mode}'. Allowed: {', '.join(sorted(VALID_RESEARCH_MODES))}"
            )

        doc, assets, _ = await ResearchStudioService.get_paper(session, user_id, document_id)
        if doc.processing_status != "completed":
            raise ValidationAppError(
                f"Research paper is currently '{doc.processing_status}'. Wait until processing completes before analyzing."
            )

        target_version = None
        if document_version_id:
            target_version = next((v for v in doc.versions if v.id == document_version_id), None)
        else:
            target_version = next(
                (v for v in doc.versions if v.version_number == doc.active_version_number),
                doc.versions[0] if doc.versions else None,
            )
        if not target_version:
            raise EntityNotFoundError("Target document version not found")

        # 1. Reopen existing persisted completed analysis if not forcing regeneration
        if not force_regenerate:
            existing_stmt = (
                select(ResearchAnalysis)
                .where(
                    and_(
                        ResearchAnalysis.user_id == user_id,
                        ResearchAnalysis.document_id == doc.id,
                        ResearchAnalysis.document_version_id == target_version.id,
                        ResearchAnalysis.analysis_mode == analysis_mode,
                        ResearchAnalysis.status == "completed",
                    )
                )
                .order_by(ResearchAnalysis.revision_number.desc())
                .limit(1)
            )
            existing = (await session.execute(existing_stmt)).scalar_one_or_none()
            if existing:
                _, assocs, evs = await ResearchStudioService.get_analysis(
                    session, user_id, existing.id, record_view=True
                )
                citations = ResearchStudioService._citations_from_evidence(doc, evs, assets)
                va_dtos = ResearchStudioService._visual_dtos_from_assets(doc, assets[:4])
                return existing, citations, va_dtos, True

        # 2. Fetch evidence for this exact document version
        ev_stmt = (
            select(DocumentEvidence)
            .where(DocumentEvidence.document_version_id == target_version.id)
            .order_by(DocumentEvidence.chunk_index.asc().nulls_last(), DocumentEvidence.page_number.asc().nulls_last())
            .limit(18)
        )
        evidences = list((await session.execute(ev_stmt)).scalars().all())
        if not evidences:
            raise ValidationAppError("No evidence chunks extracted for this paper version.")

        # Determine next revision number
        rev_stmt = select(func.coalesce(func.max(ResearchAnalysis.revision_number), 0)).where(
            and_(
                ResearchAnalysis.document_id == doc.id,
                ResearchAnalysis.document_version_id == target_version.id,
                ResearchAnalysis.analysis_mode == analysis_mode,
            )
        )
        next_rev = int((await session.execute(rev_stmt)).scalar() or 0) + 1

        # Create LearningResource + ResearchAnalysis record
        resource = LearningResource(
            user_id=user_id,
            subject_id=None,
            resource_type="research_analysis",
            title=f"{doc.display_name} — {analysis_mode.title()} (v{target_version.version_number} rev {next_rev})",
            generation_status="processing",
            generation_parameters={"analysis_mode": analysis_mode, "revision": next_rev},
            source_snapshot={"document_id": str(doc.id), "version_id": str(target_version.id)},
        )
        session.add(resource)
        await session.flush()

        analysis = ResearchAnalysis(
            user_id=user_id,
            document_id=doc.id,
            document_version_id=target_version.id,
            resource_id=resource.id,
            analysis_mode=analysis_mode,
            revision_number=next_rev,
            status="processing",
            generation_parameters={"analysis_mode": analysis_mode, "version_number": target_version.version_number},
        )
        session.add(analysis)
        await session.flush()

        # Build retrieved evidence list for strict citation validation
        asset_by_id = {a.id: a for a in assets}
        retrieved_evs: List[RetrievedEvidence] = []
        context_lines: List[str] = []
        for idx, ev in enumerate(evidences):
            va = asset_by_id.get(ev.visual_asset_id) if ev.visual_asset_id else None
            va_dto = (
                RetrievedVisualAsset(
                    asset_id=va.id,
                    document_id=doc.id,
                    document_version_id=target_version.id,
                    document_filename=doc.original_filename,
                    asset_type=va.asset_type,
                    page_number=va.page_number,
                    slide_number=va.slide_number,
                    width=va.width,
                    height=va.height,
                    bounding_box=va.bounding_box,
                    caption=va.caption,
                    ocr_text=va.ocr_text,
                    mime_type=va.mime_type,
                    url=f"/api/v1/assets/{va.id}",
                )
                if va
                else None
            )
            retrieved_evs.append(
                RetrievedEvidence(
                    evidence_id=ev.id,
                    document_id=doc.id,
                    document_version_id=target_version.id,
                    document_filename=doc.original_filename,
                    chunk_index=ev.chunk_index,
                    page_number=ev.page_number,
                    slide_number=ev.slide_number,
                    element_id=ev.element_id,
                    element_type=ev.element_type,
                    source_origin=ev.source_origin,
                    content=ev.content,
                    bounding_box=ev.bounding_box,
                    score=1.0,
                    lexical_score=1.0,
                    semantic_score=1.0,
                    visual_asset=va_dto,
                )
            )
            loc = f"Page {ev.page_number}" if ev.page_number else "Section"
            context_lines.append(f"[EV-{idx + 1}] ({doc.original_filename}, {loc}, {ev.source_origin}):\n{ev.content}")

        # Attach up to 2 figure/diagram assets when analyzing breakdown/methodology
        images_payload: List[Dict[str, Any]] = []
        if analysis_mode in ("breakdown", "methodology"):
            fig_assets = [a for a in assets if a.asset_type != "page_render"] or assets[:1]
            for fa in fig_assets[:2]:
                try:
                    if storage_adapter.exists(fa.storage_key):
                        images_payload.append(
                            {"mime_type": fa.mime_type, "data": await storage_adapter.read_bytes(fa.storage_key)}
                        )
                except Exception:
                    pass

        prompt = (
            "You are AskMyNotes Global Research Studio.\n"
            f"Paper: {doc.display_name} (Version {target_version.version_number})\n\n"
            "STRICT GROUNDING RULES:\n"
            "1. Base your analysis strictly on the [EV-k] evidence blocks provided below.\n"
            "2. Cite supporting statements inline using ONLY [EV-1], [EV-2], etc.\n"
            "3. Never fabricate citations, metrics, authors, or figures not present in the evidence.\n\n"
            f"TASK ({analysis_mode.upper()}):\n{_MODE_PROMPTS[analysis_mode]}\n\n"
            "DOCUMENT EVIDENCE:\n" + "\n\n".join(context_lines)
        )

        try:
            ai_resp = await ai_cascade.generate(
                prompt,
                images=images_payload if images_payload else None,
                gemini_api_key=gemini_api_key,
                groq_api_key=groq_api_key,
                timeout_seconds=60.0,
            )
            raw_content = ai_resp.text
            provider = ai_resp.provider
            model_name = ai_resp.model
        except Exception as exc:
            logger.warning(f"AI cascade fallback during research analysis: {exc}")
            # Provide structured grounded summary fallback from extracted evidence if AI providers offline
            raw_content = (
                f"### Research Paper {analysis_mode.title()} (Grounded Evidence Extract)\n\n"
                "_AI cloud/local generation providers are currently unreachable; displaying verified document evidence:_\n\n"
                + "\n\n".join(
                    f"**[EV-{i + 1}]** (Page {ev.page_number or 1}, {ev.source_origin}):\n{ev.content[:400]}"
                    for i, ev in enumerate(evidences[:5])
                )
            )
            provider = "evidence_fallback"
            model_name = "grounded_extract"

        # Sanitize any Mermaid blocks generated in the research output
        mermaid_blocks = extract_mermaid_blocks(raw_content)
        if mermaid_blocks:
            mb_parts: List[str] = []
            mb_cur = 0
            for b_start, b_end, b_raw in mermaid_blocks:
                b_san = sanitize_mermaid_source(b_raw)
                mb_parts.append(raw_content[mb_cur:b_start])
                mb_parts.append(f"```mermaid\n{b_san}\n```")
                mb_cur = b_end
            mb_parts.append(raw_content[mb_cur:])
            raw_content = "".join(mb_parts)

        cleaned_content, citations, _ = validate_and_bind_citations(
            raw_content,
            retrieved_evs,
            allowed_document_ids={doc.id},
            allowed_version_ids={target_version.id},
        )

        # Persist source associations for every cited (or retrieved) evidence item
        used_evs = citations if citations else ResearchStudioService._citations_from_evidence(doc, evidences[:5], assets)
        for cit in used_evs:
            session.add(
                ResourceSourceAssociation(
                    resource_id=resource.id,
                    document_id=doc.id,
                    document_version_id=target_version.id,
                    evidence_id=cit.evidence_id,
                    source_snapshot={
                        "page_number": cit.page_number,
                        "citation_tag": cit.citation_tag,
                        "excerpt": cit.excerpt[:250],
                    },
                )
            )

        now = utc_now()
        analysis.status = "completed"
        analysis.content = cleaned_content
        analysis.model_provider = provider
        analysis.model_name = model_name
        analysis.completed_at = now

        resource.generation_status = "completed"
        resource.view_count = 1
        resource.last_viewed_at = now
        resource.updated_at = now

        doc.last_analyzed_at = now
        doc.updated_at = now

        session.add(
            StudyActivity(
                user_id=user_id,
                subject_id=None,
                resource_id=resource.id,
                document_id=doc.id,
                activity_type="research_analyzed",
                occurred_at=now,
                metadata_={"mode": analysis_mode, "version": target_version.version_number, "revision": next_rev},
            )
        )
        await session.flush()

        va_dtos = ResearchStudioService._visual_dtos_from_assets(doc, assets[:4])
        return analysis, used_evs, va_dtos, False

    @staticmethod
    def _citations_from_evidence(
        doc: Document,
        evidences: List[DocumentEvidence],
        assets: List[VisualAsset],
    ) -> List[ValidatedCitation]:
        asset_by_id = {a.id: a for a in assets}
        result: List[ValidatedCitation] = []
        for idx, ev in enumerate(evidences):
            va = asset_by_id.get(ev.visual_asset_id) if ev.visual_asset_id else None
            result.append(
                ValidatedCitation(
                    evidence_id=ev.id,
                    document_id=doc.id,
                    document_version_id=ev.document_version_id,
                    filename=doc.original_filename,
                    page_number=ev.page_number,
                    slide_number=ev.slide_number,
                    element_id=ev.element_id,
                    element_type=ev.element_type,
                    source_origin=ev.source_origin,
                    bounding_box=ev.bounding_box,
                    excerpt=ev.content[:500] + ("..." if len(ev.content) > 500 else ""),
                    score=1.0,
                    visual_asset_id=va.id if va else None,
                    visual_asset_url=f"/api/v1/assets/{va.id}" if va else None,
                    citation_tag=f"EV-{idx + 1}",
                    validation_status="verified",
                )
            )
        return result

    @staticmethod
    def _visual_dtos_from_assets(doc: Document, assets: List[VisualAsset]) -> List[RetrievedVisualAsset]:
        return [
            RetrievedVisualAsset(
                asset_id=a.id,
                document_id=doc.id,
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


research_service = ResearchStudioService()

