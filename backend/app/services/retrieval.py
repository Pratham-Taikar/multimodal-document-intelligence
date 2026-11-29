"""Evidence-first hybrid retrieval (Lexical PostgreSQL TSVector + Vector Similarity + Visual Intent)."""

import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.entities import Document, DocumentEvidence, DocumentVersion, VisualAsset
from app.services.embeddings import compute_local_embedding, cosine_similarity

_STOP_WORDS: Set[str] = {
    "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
    "which", "who", "whom", "whose", "why", "how", "are", "was", "were", "been",
    "being", "have", "has", "had", "does", "did", "can", "could", "will", "would",
    "should", "about", "into", "explain", "describe", "show", "tell", "give",
    "please", "there", "their", "they", "them", "then", "than", "also", "only",
    "your", "notes", "document", "paper", "file", "detail", "details", "detailed",
    "complete", "entire", "full", "overview", "summary", "summarize", "outline",
    "list", "compare", "comparison", "difference", "differences", "versus",
}

_VISUAL_KEYWORDS: Set[str] = {
    "diagram", "diagrams", "flowchart", "flowcharts", "architecture", "chart",
    "charts", "graph", "graphs", "plot", "plots", "figure", "figures", "fig",
    "image", "images", "picture", "pictures", "photo", "photos", "screenshot",
    "circuit", "circuits", "schematic", "schematics", "visual", "visuals",
    "illustration", "table", "tables", "pipeline", "drawing", "sketch", "workflow",
}

_SYLLABUS_QUERY_RE = re.compile(
    r"\b(?:syllabus|curriculum|course\s+outline|course\s+contents?|course\s+structure|module\s*-?\s*wise|unit\s*-?\s*wise)\b",
    re.IGNORECASE,
)
_ALGORITHM_QUERY_RE = re.compile(
    r"\b(?:algorithm|pseudocode|pseudo-code|procedure|backtracking|step\s*-?\s*by\s*-?\s*step|time\s+complexity|space\s+complexity)\b",
    re.IGNORECASE,
)
_COMPARISON_QUERY_RE = re.compile(
    r"\b(?:compare|comparison|difference|differences|distinguish|contrast|versus|vs\.?)\b",
    re.IGNORECASE,
)
_MODULE_REF_RE = re.compile(r"\b(?:module|unit|chapter)\s*#?\s*([0-9]+|[ivx]{1,5})\b", re.IGNORECASE)
_EXPLICIT_ARTIFACT_RE = re.compile(
    r"\b(assignment|homework|hw|lab|lecture|notes?|experiment|quiz|tutorial|module|unit|chapter)\s*[#_-]?\s*(\d+)\b",
    re.IGNORECASE,
)
_EXPLICIT_FILENAME_RE = re.compile(r"([a-z0-9_.\-]+\.(?:pdf|docx?|pptx?|txt|png|jpe?g|webp))\b", re.IGNORECASE)

_SYLLABUS_FILENAME_HINTS = ("syllabus", "curriculum", "course_outline", "course-outline", "courseplan", "course_plan")
_ASSIGNMENT_FILENAME_HINTS = ("assignment", "homework", "hw_", "hw-", "quiz", "exam", "solution", "submission", "lab_report")
_SYLLABUS_CONTENT_HINTS = (
    "syllabus", "course objective", "course outcome", "prerequisites",
    "text book", "textbook", "reference book", "evaluation scheme", "credits",
)

_PAGE_REF_RE = re.compile(r"\b(?:page|pg|p)\.?\s*(\d+)\b", re.IGNORECASE)
_SLIDE_REF_RE = re.compile(r"\bslide\s*(\d+)\b", re.IGNORECASE)
_FIG_REF_RE = re.compile(r"\b(?:figure|fig)\.?\s*(\d+)\b", re.IGNORECASE)


@dataclass
class QueryIntent:
    """Parsed retrieval intent including semantic intent type, visual cues, and explicit locators."""
    is_visual: bool
    target_page: Optional[int]
    target_slide: Optional[int]
    target_figure: Optional[int]
    keywords: List[str]
    intent_type: str = "general"
    target_module: Optional[str] = None
    target_doc_hint: Optional[str] = None
    scope_reason: Optional[str] = None
    scoped_document_ids: List[uuid.UUID] = field(default_factory=list)
    syllabus_not_found: bool = False
    available_filenames: List[str] = field(default_factory=list)


@dataclass
class RetrievedVisualAsset:
    """Visual asset retrieved alongside evidence."""
    asset_id: uuid.UUID
    document_id: uuid.UUID
    document_version_id: uuid.UUID
    document_filename: str
    asset_type: str
    page_number: Optional[int]
    slide_number: Optional[int]
    width: Optional[int]
    height: Optional[int]
    bounding_box: Optional[Dict[str, Any]]
    caption: Optional[str]
    ocr_text: Optional[str]
    mime_type: str
    url: str


@dataclass
class RetrievedEvidence:
    """Validated, traceable evidence unit returned by hybrid retrieval."""
    evidence_id: uuid.UUID
    document_id: uuid.UUID
    document_version_id: uuid.UUID
    document_filename: str
    chunk_index: Optional[int]
    page_number: Optional[int]
    slide_number: Optional[int]
    element_id: Optional[str]
    element_type: str
    source_origin: str
    content: str
    bounding_box: Optional[Dict[str, Any]]
    score: float
    lexical_score: float
    semantic_score: float
    visual_asset: Optional[RetrievedVisualAsset] = None


def analyze_query_intent(query: str) -> QueryIntent:
    text = query or ""
    tokens = re.findall(r"[a-z0-9]{2,}", text.lower())
    keywords = [t for t in tokens if t not in _STOP_WORDS]
    is_visual = any(t in _VISUAL_KEYWORDS for t in tokens)

    page_match = _PAGE_REF_RE.search(text)
    slide_match = _SLIDE_REF_RE.search(text)
    fig_match = _FIG_REF_RE.search(text)
    module_match = _MODULE_REF_RE.search(text)

    if _SYLLABUS_QUERY_RE.search(text):
        intent_type = "syllabus"
    elif is_visual:
        intent_type = "diagram"
    elif _COMPARISON_QUERY_RE.search(text):
        intent_type = "comparison"
    elif _ALGORITHM_QUERY_RE.search(text):
        intent_type = "algorithm"
    else:
        intent_type = "general"

    target_doc_hint: Optional[str] = None
    fname_match = _EXPLICIT_FILENAME_RE.search(text)
    if fname_match:
        target_doc_hint = fname_match.group(1).lower()
    else:
        art_match = _EXPLICIT_ARTIFACT_RE.search(text)
        if art_match and art_match.group(1).lower() not in ("module", "unit", "chapter"):
            target_doc_hint = f"{art_match.group(1).lower()} {art_match.group(2)}"

    return QueryIntent(
        is_visual=is_visual,
        target_page=int(page_match.group(1)) if page_match else None,
        target_slide=int(slide_match.group(1)) if slide_match else None,
        target_figure=int(fig_match.group(1)) if fig_match else None,
        keywords=keywords,
        intent_type=intent_type,
        target_module=module_match.group(1).upper() if module_match else None,
        target_doc_hint=target_doc_hint,
    )


def _normalize_doc_label(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (name or "").lower()).strip()


def _resolve_document_scope(
    rows: Sequence[Any],
    intent: QueryIntent,
) -> Tuple[List[Any], Dict[uuid.UUID, str]]:
    """
    Resolve which documents in the workspace should be searched based on query intent
    and explicit file/type hints. Prevents syllabus queries from pulling assignments.
    """
    doc_names: Dict[uuid.UUID, str] = {}
    chunks_by_doc: Dict[uuid.UUID, List[Any]] = {}
    for row in rows:
        ev, doc_id, doc_filename = row[0], row[1], row[2]
        doc_names[doc_id] = doc_filename
        chunks_by_doc.setdefault(doc_id, []).append(row)

    intent.available_filenames = sorted(set(doc_names.values()))
    if not doc_names:
        return list(rows), {}

    # 1. Explicit document hint (filename or "Assignment 3" / "Lab 2")
    if intent.target_doc_hint:
        hint_norm = _normalize_doc_label(intent.target_doc_hint)
        hint_parts = hint_norm.split()
        matched_ids: List[uuid.UUID] = []
        for doc_id, fname in doc_names.items():
            fname_lower = fname.lower()
            fname_norm = _normalize_doc_label(fname_lower.rsplit(".", 1)[0])
            if intent.target_doc_hint in fname_lower:
                matched_ids.append(doc_id)
            elif hint_parts and all(
                re.search(rf"\b{re.escape(part)}\b", fname_norm) for part in hint_parts
            ):
                matched_ids.append(doc_id)
        if matched_ids:
            intent.scoped_document_ids = matched_ids
            intent.scope_reason = f"explicit_document_match:{intent.target_doc_hint}"
            filtered = [r for r in rows if r[1] in matched_ids]
            return filtered, {did: doc_names[did] for did in matched_ids}

    # 2. Syllabus-specific document scope resolution
    if intent.intent_type == "syllabus":
        syllabus_scores: Dict[uuid.UUID, float] = {}
        for doc_id, fname in doc_names.items():
            fname_lower = fname.lower()
            doc_rows = sorted(chunks_by_doc[doc_id], key=lambda r: (r[0].chunk_index or 0))
            early_text = " ".join((r[0].content or "") for r in doc_rows[:6]).lower()

            score = 0.0
            has_syllabus_name = any(h in fname_lower for h in _SYLLABUS_FILENAME_HINTS)
            has_assignment_name = any(h in fname_lower for h in _ASSIGNMENT_FILENAME_HINTS)

            if has_syllabus_name:
                score += 6.0
            if has_assignment_name and not has_syllabus_name:
                score -= 5.0

            content_hits = sum(1 for h in _SYLLABUS_CONTENT_HINTS if h in early_text)
            score += min(3.0, content_hits * 1.2)

            module_markers = set(re.findall(r"\b(?:module|unit)\s*(?:\d+|[ivx]{1,4})\b", early_text))
            if len(module_markers) >= 2:
                score += 2.0
            elif len(module_markers) == 1 and not has_assignment_name:
                score += 0.75

            syllabus_scores[doc_id] = score

        candidates = [did for did, sc in syllabus_scores.items() if sc >= 2.0]
        if not candidates:
            intent.syllabus_not_found = True
            intent.scope_reason = "no_syllabus_document"
            return [], doc_names

        max_sc = max(syllabus_scores[did] for did in candidates)
        best_docs = [did for did in candidates if syllabus_scores[did] >= max_sc - 1.5]
        intent.scoped_document_ids = best_docs
        intent.scope_reason = "syllabus_document_scope"
        filtered = [r for r in rows if r[1] in best_docs]
        return filtered, {did: doc_names[did] for did in best_docs}

    return list(rows), doc_names


def _annotate_module_sections(rows: Sequence[Any]) -> Dict[uuid.UUID, Optional[str]]:
    """Walk chunks in order per document version and infer active module/unit heading per evidence id."""
    by_ver: Dict[uuid.UUID, List[Any]] = {}
    for r in rows:
        by_ver.setdefault(r[3], []).append(r)

    section_by_ev: Dict[uuid.UUID, Optional[str]] = {}
    for ver_rows in by_ver.values():
        ordered = sorted(ver_rows, key=lambda r: (r[0].chunk_index if r[0].chunk_index is not None else 999999))
        current_mod: Optional[str] = None
        for r in ordered:
            ev = r[0]
            mods_found = _MODULE_REF_RE.findall(ev.content or "")
            if mods_found:
                # Use the last declared module marker if chunk advances across sections,
                # or keep exact multi-module awareness via content regex below.
                current_mod = mods_found[-1].upper()
            section_by_ev[ev.id] = current_mod
    return section_by_ev


def _keyword_overlap_score(keywords: Sequence[str], text: str) -> float:
    if not keywords or not text:
        return 0.0
    lowered = text.lower()
    text_tokens = set(re.findall(r"[a-z0-9]{2,}", lowered))
    hits = 0.0
    for kw in keywords:
        if kw in text_tokens:
            hits += 1.0
        elif len(kw) >= 4 and any(kw in tt or tt in kw for tt in text_tokens if len(tt) >= 4):
            hits += 0.65
    return hits / len(keywords)


class HybridRetrievalService:
    """Performs user-scoped hybrid retrieval over PostgreSQL DocumentEvidence & VisualAsset records."""

    async def retrieve(
        self,
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        subject_id: Optional[uuid.UUID] = None,
        document_id: Optional[uuid.UUID] = None,
        document_version_id: Optional[uuid.UUID] = None,
        limit: int = settings.RAG_MAX_EVIDENCE,
        min_score: float = settings.RAG_MIN_RELEVANCE_SCORE,
    ) -> tuple[List[RetrievedEvidence], QueryIntent]:
        intent = analyze_query_intent(query)
        query_vec = compute_local_embedding(query)

        # Build strict ownership + active version scope query
        filters = [
            Document.user_id == user_id,
            Document.deleted_at.is_(None),
        ]
        if subject_id is not None:
            filters.append(Document.subject_id == subject_id)
        if document_id is not None:
            filters.append(Document.id == document_id)
        if document_version_id is not None:
            filters.append(DocumentVersion.id == document_version_id)
        else:
            filters.append(DocumentVersion.version_number == Document.active_version_number)

        # PostgreSQL FTS rank expression (safe against empty queries)
        clean_q = re.sub(r"[^\w\s]+", " ", query or "").strip()
        if clean_q:
            ts_query = func.websearch_to_tsquery("english", clean_q)
            ts_rank_expr = func.coalesce(func.ts_rank_cd(DocumentEvidence.search_tsv, ts_query), 0.0)
        else:
            ts_rank_expr = func.cast(0.0, DocumentEvidence.confidence_score.type)

        stmt = (
            select(
                DocumentEvidence,
                Document.id.label("doc_id"),
                Document.original_filename.label("doc_filename"),
                DocumentVersion.id.label("ver_id"),
                ts_rank_expr.label("fts_rank"),
                VisualAsset,
            )
            .join(DocumentVersion, DocumentEvidence.document_version_id == DocumentVersion.id)
            .join(Document, DocumentVersion.document_id == Document.id)
            .outerjoin(VisualAsset, DocumentEvidence.visual_asset_id == VisualAsset.id)
            .where(and_(*filters))
        )

        rows = (await session.execute(stmt)).all()
        if not rows:
            return [], intent

        # Resolve document-level scope (syllabus isolation, explicit document hints, etc.)
        rows, scoped_docs = _resolve_document_scope(rows, intent)
        if intent.syllabus_not_found or not rows:
            return [], intent

        section_by_ev = _annotate_module_sections(rows)
        is_syllabus_scoped = intent.scope_reason == "syllabus_document_scope"

        # Precompute whether target_module explicitly appears in any scoped chunk
        target_mod_pattern = (
            re.compile(rf"\b(?:module|unit|chapter)\s*#?\s*{re.escape(intent.target_module)}\b", re.IGNORECASE)
            if intent.target_module
            else None
        )
        has_target_mod_hits = bool(
            target_mod_pattern
            and any(
                target_mod_pattern.search(r[0].content or "") or section_by_ev.get(r[0].id) == intent.target_module
                for r in rows
            )
        )

        # Also fetch page/slide visual assets map for fallback visual attachment when evidence shares a page
        va_stmt = (
            select(VisualAsset, Document.original_filename)
            .join(DocumentVersion, VisualAsset.document_version_id == DocumentVersion.id)
            .join(Document, DocumentVersion.document_id == Document.id)
            .where(and_(*filters))
        )
        va_rows = (await session.execute(va_stmt)).all()
        if intent.scoped_document_ids:
            scoped_set = set(intent.scoped_document_ids)
            va_rows = [r for r in va_rows if r[0].document_id in scoped_set]

        page_assets_by_doc: Dict[tuple[uuid.UUID, Optional[int], Optional[int]], List[tuple[VisualAsset, str]]] = {}
        for va_obj, va_fname in va_rows:
            k = (va_obj.document_version_id, va_obj.page_number, va_obj.slide_number)
            page_assets_by_doc.setdefault(k, []).append((va_obj, va_fname))

        scored: List[RetrievedEvidence] = []
        for ev, doc_id, doc_filename, ver_id, fts_rank, linked_va in rows:
            kw_score = _keyword_overlap_score(intent.keywords, ev.content)
            fts_norm = min(1.0, float(fts_rank or 0.0) * 2.5)
            lexical_score = max(kw_score, 0.65 * kw_score + 0.35 * fts_norm)

            ev_vec = ev.embedding_vector or compute_local_embedding(ev.content)
            semantic_score = cosine_similarity(query_vec, ev_vec)

            # Combined base relevance
            score = 0.55 * lexical_score + 0.45 * semantic_score

            # Document/module scope boosts
            locator_matched = False
            if doc_id in intent.scoped_document_ids:
                score += 0.25
                if is_syllabus_scoped and intent.target_module is None:
                    locator_matched = True

            if target_mod_pattern is not None and has_target_mod_hits:
                in_content = bool(target_mod_pattern.search(ev.content or ""))
                in_section = section_by_ev.get(ev.id) == intent.target_module
                if in_content or in_section:
                    score += 0.40
                    locator_matched = True
                elif section_by_ev.get(ev.id) is not None and section_by_ev.get(ev.id) != intent.target_module:
                    # Strictly exclude chunks clearly belonging to a different module
                    continue

            # Locator alignment (explicit page/slide/figure requests)
            if intent.target_page is not None:
                if ev.page_number == intent.target_page:
                    score += 0.35
                    locator_matched = True
                elif ev.page_number is not None:
                    score -= 0.15
            if intent.target_slide is not None:
                if ev.slide_number == intent.target_slide:
                    score += 0.35
                    locator_matched = True
                elif ev.slide_number is not None:
                    score -= 0.15
            if intent.target_figure is not None:
                fig_pattern = re.compile(rf"\b(?:fig(?:ure)?)\s*\.?\s*{intent.target_figure}\b", re.IGNORECASE)
                if fig_pattern.search(ev.content):
                    score += 0.30
                    locator_matched = True

            # Visual relevance boost when user asks about diagrams/charts/figures/tables/images
            is_visual_evidence = (
                ev.visual_asset_id is not None
                or ev.element_type in ("diagram", "figure", "chart", "image", "table", "ocr_page")
                or ev.source_origin in ("vision", "ocr")
            )
            if intent.is_visual and is_visual_evidence:
                score += 0.18

            # Strict threshold gate: prevent returning completely unrelated chunks
            if not locator_matched:
                if kw_score == 0.0 and semantic_score < 0.25 and not (intent.is_visual and is_visual_evidence and semantic_score >= 0.12):
                    continue
                if score < min_score:
                    continue

            # Resolve best VisualAsset (direct link or same-page embedded/page render asset for visual queries)
            resolved_va: Optional[VisualAsset] = linked_va
            if resolved_va is None and (intent.is_visual or locator_matched):
                candidates = page_assets_by_doc.get((ver_id, ev.page_number, ev.slide_number), [])
                # Prefer embedded diagram/figure/chart/uploaded_image over full page render
                preferred = [
                    c[0] for c in candidates if c[0].asset_type != "page_render"
                ] or [c[0] for c in candidates]
                if preferred:
                    resolved_va = preferred[0]

            va_dto: Optional[RetrievedVisualAsset] = None
            if resolved_va is not None:
                va_dto = RetrievedVisualAsset(
                    asset_id=resolved_va.id,
                    document_id=resolved_va.document_id,
                    document_version_id=resolved_va.document_version_id,
                    document_filename=doc_filename,
                    asset_type=resolved_va.asset_type,
                    page_number=resolved_va.page_number,
                    slide_number=resolved_va.slide_number,
                    width=resolved_va.width,
                    height=resolved_va.height,
                    bounding_box=resolved_va.bounding_box,
                    caption=resolved_va.caption,
                    ocr_text=resolved_va.ocr_text,
                    mime_type=resolved_va.mime_type,
                    url=f"/api/v1/assets/{resolved_va.id}",
                )

            scored.append(
                RetrievedEvidence(
                    evidence_id=ev.id,
                    document_id=doc_id,
                    document_version_id=ver_id,
                    document_filename=doc_filename,
                    chunk_index=ev.chunk_index,
                    page_number=ev.page_number,
                    slide_number=ev.slide_number,
                    element_id=ev.element_id,
                    element_type=ev.element_type,
                    source_origin=ev.source_origin,
                    content=ev.content,
                    bounding_box=ev.bounding_box,
                    score=round(max(0.0, min(1.0, score)), 4),
                    lexical_score=round(lexical_score, 4),
                    semantic_score=round(semantic_score, 4),
                    visual_asset=va_dto,
                )
            )

        # If visual query matched a VisualAsset directly whose text evidence wasn't scored yet
        # (e.g., an image with minimal OCR text), check standalone visual assets
        if intent.is_visual:
            already_va_ids = {s.visual_asset.asset_id for s in scored if s.visual_asset}
            for va_obj, va_fname in va_rows:
                if va_obj.id in already_va_ids:
                    continue
                locator_ok = (
                    (intent.target_page is not None and va_obj.page_number == intent.target_page)
                    or (intent.target_slide is not None and va_obj.slide_number == intent.target_slide)
                )
                searchable = f"{va_obj.caption or ''} {va_obj.ocr_text or ''} {va_obj.asset_type}"
                kw_s = _keyword_overlap_score(intent.keywords, searchable)
                if not locator_ok and kw_s < 0.15 and va_obj.asset_type == "page_render":
                    continue
                if not locator_ok and va_obj.asset_type == "uploaded_image" and len(va_rows) <= 3:
                    pass  # direct visual asset in small image workspace
                elif not locator_ok and kw_s == 0.0:
                    continue

                # Find matching evidence row for this asset if one exists
                ev_match = next(
                    (r[0] for r in rows if r[0].visual_asset_id == va_obj.id),
                    None,
                )
                if ev_match:
                    va_dto = RetrievedVisualAsset(
                        asset_id=va_obj.id,
                        document_id=va_obj.document_id,
                        document_version_id=va_obj.document_version_id,
                        document_filename=va_fname,
                        asset_type=va_obj.asset_type,
                        page_number=va_obj.page_number,
                        slide_number=va_obj.slide_number,
                        width=va_obj.width,
                        height=va_obj.height,
                        bounding_box=va_obj.bounding_box,
                        caption=va_obj.caption,
                        ocr_text=va_obj.ocr_text,
                        mime_type=va_obj.mime_type,
                        url=f"/api/v1/assets/{va_obj.id}",
                    )
                    scored.append(
                        RetrievedEvidence(
                            evidence_id=ev_match.id,
                            document_id=va_obj.document_id,
                            document_version_id=va_obj.document_version_id,
                            document_filename=va_fname,
                            chunk_index=ev_match.chunk_index,
                            page_number=ev_match.page_number,
                            slide_number=ev_match.slide_number,
                            element_id=ev_match.element_id,
                            element_type=ev_match.element_type,
                            source_origin=ev_match.source_origin,
                            content=ev_match.content,
                            bounding_box=ev_match.bounding_box,
                            score=round(0.45 + 0.35 * kw_s + (0.2 if locator_ok else 0.0), 4),
                            lexical_score=round(kw_s, 4),
                            semantic_score=0.25,
                            visual_asset=va_dto,
                        )
                    )

        # Deduplicate by evidence_id keeping highest score, then sort appropriately
        best_by_id: Dict[uuid.UUID, RetrievedEvidence] = {}
        for item in scored:
            existing = best_by_id.get(item.evidence_id)
            if existing is None or item.score > existing.score:
                best_by_id[item.evidence_id] = item

        ranked = sorted(best_by_id.values(), key=lambda x: x.score, reverse=True)
        if is_syllabus_scoped and intent.target_module is None:
            effective_limit = max(limit, 12)
            ordered = sorted(
                ranked[:effective_limit],
                key=lambda x: (x.document_filename, x.page_number or 0, x.chunk_index if x.chunk_index is not None else 999999),
            )
            return ordered, intent

        if ranked and ranked[0].score >= 0.45 and not intent.scoped_document_ids:
            cutoff = max(min_score, ranked[0].score * 0.45)
            ranked = [r for r in ranked if r.score >= cutoff]

        return ranked[:limit], intent


retrieval_service = HybridRetrievalService()

