"""Evidence-first multimodal RAG service with strict citation validation."""

import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import logger
from app.services.ai_cascade import ai_cascade
from app.services.diagrams import (
    classify_diagram_intent,
    extract_mermaid_blocks,
    generate_deterministic_fallback_diagram,
    sanitize_mermaid_source,
    select_recommended_diagram_type,
    validate_mermaid_diagram,
)
from app.services.embeddings import compute_local_embedding, cosine_similarity
from app.services.retrieval import (
    QueryIntent,
    RetrievedEvidence,
    RetrievedVisualAsset,
    retrieval_service,
)
from app.storage.local import storage_adapter

INSUFFICIENT_EVIDENCE_MESSAGE = (
    "I could not find sufficient evidence in the selected documents to answer this question reliably."
)

_EV_TAG_RE = re.compile(r"\[EV-(\d+)\]", re.IGNORECASE)
_CLAIM_STOP_WORDS = {
    "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
    "which", "who", "are", "was", "were", "been", "being", "have", "has", "had",
    "does", "did", "can", "could", "will", "would", "should", "about", "into",
    "see", "also", "above", "below", "here", "there", "their", "they", "them",
    "these", "those", "such", "more", "most", "some", "only", "both", "each",
    "uses", "used", "using", "based", "follows", "shown", "shows", "given",
}


@dataclass
class ValidatedCitation:
    """Strictly validated citation derived from a real retrieved DocumentEvidence row."""
    evidence_id: uuid.UUID
    document_id: uuid.UUID
    document_version_id: uuid.UUID
    filename: str
    page_number: Optional[int]
    slide_number: Optional[int]
    element_id: Optional[str]
    element_type: str
    source_origin: str
    bounding_box: Optional[Dict[str, Any]]
    excerpt: str
    score: float
    visual_asset_id: Optional[uuid.UUID] = None
    visual_asset_url: Optional[str] = None
    citation_tag: str = ""
    validation_status: str = "verified"


@dataclass
class RAGQueryResult:
    """Complete grounded RAG output including answer, validated citations, and visual assets."""
    answer: str
    confidence: str
    insufficient_evidence: bool
    citations: List[ValidatedCitation] = field(default_factory=list)
    visual_assets: List[RetrievedVisualAsset] = field(default_factory=list)
    rejected_citations: List[str] = field(default_factory=list)
    provider: Optional[str] = None
    model: Optional[str] = None
    is_visual_query: bool = False
    explainable_citation: Optional[Any] = None


_EMBEDDED_VISUAL_PREFIX_RE = re.compile(r"Embedded Visual\s*#\d+\s+in\s+[^:\n]+:\s*", re.IGNORECASE)
_OCR_PAGE_MARKER_RE = re.compile(r"\[OCR_PAGE_\d+\]", re.IGNORECASE)


def clean_qa_snippet(text: str) -> str:
    """Strip noisy visual/OCR boilerplate and normalize glued OCR spacing safely."""
    if not text:
        return ""
    s = str(text).replace("\x00", "").replace("\u0000", "")
    s = _EMBEDDED_VISUAL_PREFIX_RE.sub("", s)
    s = _OCR_PAGE_MARKER_RE.sub(" ", s)
    s = re.sub(r"\*{3,}|={3,}|_{3,}|-{3,}", " ", s)
    s = re.sub(r"([A-Za-z]{2,})-\s*\n\s*([a-z]{2,})", r"\1\2", s)
    s = re.sub(r"([a-z])\.([A-Z])", r"\1. \2", s)
    s = re.sub(r",([A-Za-z])", r", \1", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def truncate_at_boundary(text: str, max_len: int = 260) -> str:
    """Truncate text at the last sentence or word boundary before max_len (never mid-word)."""
    s = (text or "").strip()
    if len(s) <= max_len:
        return s
    head = s[:max_len]
    min_break = max(1, max_len // 2)
    last_sentence = max(head.rfind(". "), head.rfind("! "), head.rfind("? "))
    if last_sentence >= min_break:
        return head[: last_sentence + 1].strip()
    last_space = head.rfind(" ")
    if last_space > 0:
        return head[:last_space].rstrip(" ,;:-") + "…"
    return head + "…"


def _extract_claim_window(text: str, start: int, end: int) -> str:
    """Extract the local sentence or bullet claim surrounding an [EV-k] marker."""
    left_nl = text.rfind("\n", 0, start)
    left_dot = max(text.rfind(". ", 0, start), text.rfind("! ", 0, start), text.rfind("? ", 0, start))
    seg_start = max(left_nl + 1, left_dot + 2 if left_dot != -1 else 0, 0)

    right_nl = text.find("\n", end)
    next_punct = [idx for idx in (text.find(". ", end), text.find("! ", end), text.find("? ", end)) if idx != -1]
    candidates = [idx for idx in ([right_nl] if right_nl != -1 else []) + next_punct]
    seg_end = min(candidates) if candidates else len(text)

    local = _EV_TAG_RE.sub("", text[seg_start:seg_end])
    local = re.sub(r"[`*_#|>-]+", " ", local).strip()

    # If the immediate clause is very short (e.g. a label or "see diagram"), broaden to surrounding paragraph
    tokens = [t for t in re.findall(r"[a-z0-9]{3,}", local.lower()) if t not in _CLAIM_STOP_WORDS]
    if len(tokens) < 2:
        p_start = text.rfind("\n\n", 0, start)
        p_end = text.find("\n\n", end)
        para = _EV_TAG_RE.sub("", text[(p_start + 2 if p_start != -1 else 0):(p_end if p_end != -1 else len(text))])
        para = re.sub(r"```[\s\S]*?```", " ", para)
        return re.sub(r"[`*_#|>-]+", " ", para).strip()
    return local


def _is_claim_supported(claim_text: str, ev: RetrievedEvidence) -> bool:
    """Verify lexically or semantically that the cited evidence content supports the claim."""
    claim_tokens = [t for t in re.findall(r"[a-z0-9]{3,}", (claim_text or "").lower()) if t not in _CLAIM_STOP_WORDS]
    if len(claim_tokens) < 2:
        return True

    va_extra = ""
    if ev.visual_asset is not None:
        va_extra = f" {ev.visual_asset.caption or ''} {ev.visual_asset.ocr_text or ''} {ev.visual_asset.asset_type or ''}"
    ev_searchable = f"{ev.content} {ev.document_filename}{va_extra}".lower()
    ev_tokens = set(re.findall(r"[a-z0-9]{3,}", ev_searchable))

    hits = 0
    for ct in claim_tokens:
        if ct in ev_tokens:
            hits += 1
        elif len(ct) >= 5 and any(ct in et or et in ct for et in ev_tokens if len(et) >= 5):
            hits += 1

    ratio = hits / len(claim_tokens)
    if hits >= 2 or ratio >= 0.25:
        return True

    sem_sim = cosine_similarity(
        compute_local_embedding(claim_text),
        compute_local_embedding(ev_searchable),
    )
    if sem_sim >= 0.22 or (hits >= 1 and sem_sim >= 0.14):
        return True
    return False


def validate_and_bind_citations(
    raw_answer: str,
    retrieved: List[RetrievedEvidence],
    *,
    allowed_document_ids: Optional[set[uuid.UUID]] = None,
    allowed_version_ids: Optional[set[uuid.UUID]] = None,
    verify_claim_support: bool = True,
) -> tuple[str, List[ValidatedCitation], List[str]]:
    """
    Parse [EV-k] markers from model output, reject fabricated, unauthorized, or
    claim-unsupported references without silently swapping them, and construct strictly bound citations.
    """
    retrieved_by_idx: Dict[int, RetrievedEvidence] = {
        idx + 1: ev for idx, ev in enumerate(retrieved)
    }

    text = raw_answer or ""
    cited_indices: List[int] = []
    rejected: List[str] = []

    def _replace_tag(match: re.Match[str]) -> str:
        num = int(match.group(1))
        ev = retrieved_by_idx.get(num)
        if ev is None:
            rejected.append(match.group(0))
            return ""
        if allowed_document_ids is not None and ev.document_id not in allowed_document_ids:
            rejected.append(match.group(0))
            return ""
        if allowed_version_ids is not None and ev.document_version_id not in allowed_version_ids:
            rejected.append(match.group(0))
            return ""
        if verify_claim_support:
            claim_text = _extract_claim_window(text, match.start(), match.end())
            if not _is_claim_supported(claim_text, ev):
                rejected.append(match.group(0))
                return ""
        if num not in cited_indices:
            cited_indices.append(num)
        return f"[EV-{num}]"

    cleaned_answer = _EV_TAG_RE.sub(_replace_tag, text).strip()
    cleaned_answer = re.sub(r" {2,}", " ", cleaned_answer)
    # Clean dangling spaces before punctuation left by stripped unsupported tags
    cleaned_answer = re.sub(r"\s+([.,;:])", r"\1", cleaned_answer)

    # Check if the model explicitly cited valid [EV-k] tags
    if cited_indices:
        selected_pairs = [(idx, retrieved_by_idx[idx]) for idx in cited_indices]
    elif rejected:
        # Model emitted only invalid/unsupported citations; do NOT silently substitute other sources!
        selected_pairs = []
    else:
        # Model omitted [EV-k] inline brackets while answering from retrieved context:
        # only attach evidence items from top candidates that actually support the answer text.
        plain_answer = re.sub(r"```[\s\S]*?```", " ", cleaned_answer)
        selected_pairs = [
            (idx + 1, ev)
            for idx, ev in enumerate(retrieved[:4])
            if _is_claim_supported(plain_answer, ev)
        ]

    citations: List[ValidatedCitation] = []
    for tag_idx, ev in selected_pairs:
        va = ev.visual_asset
        citations.append(
            ValidatedCitation(
                evidence_id=ev.evidence_id,
                document_id=ev.document_id,
                document_version_id=ev.document_version_id,
                filename=ev.document_filename,
                page_number=ev.page_number,
                slide_number=ev.slide_number,
                element_id=ev.element_id,
                element_type=ev.element_type,
                source_origin=ev.source_origin,
                bounding_box=ev.bounding_box,
                excerpt=(
                    ev.content
                    if len(ev.content) <= 500
                    else truncate_at_boundary(ev.content, 500)
                ),
                score=ev.score,
                visual_asset_id=va.asset_id if va else None,
                visual_asset_url=va.url if va else None,
                citation_tag=f"EV-{tag_idx}",
                validation_status="verified",
            )
        )

    return cleaned_answer, citations, rejected


def _build_formatting_instructions(intent: QueryIntent, query: str) -> str:
    """Build query-intent-specific markdown structure and diagram generation guidance."""
    sections: List[str] = [
        "ANSWER STRUCTURE & FORMATTING RULES:",
        "- Write cleanly structured academic Markdown with headings, concise bullets, and inline [EV-k] citations.",
        "- Do NOT dump raw text without organization, and NEVER invent topics, formulas, books, or complexity not found in the evidence.",
    ]

    if intent.intent_type == "syllabus":
        sections.extend([
            "- SYLLABUS FORMAT:",
            "  - Start with a top-level title (including course title/code if present in evidence).",
            "  - Organize strictly Module-wise / Unit-wise using `## Module <N>: <Title>` headings matching the syllabus document.",
            "  - Under each module, list Topics and Subtopics as clean bullets with [EV-k] citations.",
            "  - Include Textbooks / Reference Books / Prerequisites ONLY if explicitly present in the evidence.",
        ])
    elif intent.intent_type == "algorithm":
        sections.extend([
            "- ALGORITHM FORMAT:",
            "  - Use clear headings: `### Definition / Overview`, `### Step-by-Step Procedure` (numbered steps), and `### Example / Trace` (only if present in evidence).",
            "  - Include `### Time & Space Complexity` ONLY if explicitly stated in the retrieved evidence.",
        ])
    elif intent.intent_type == "comparison":
        sections.extend([
            "- COMPARISON FORMAT:",
            "  - Include a clean Markdown table comparing key dimensions (`| Aspect | ... |`), followed by concise takeaway bullets with [EV-k].",
            "  - Mark any unstated comparison detail as `Not stated in sources` rather than guessing.",
        ])

    req_diag, diag_kind, rec_type = classify_diagram_intent(query)
    if req_diag:
        sections.extend([
            "- SEMANTIC MERMAID DIAGRAM RULES:",
            f"  - Start a fenced ```mermaid code block with `{rec_type}` on the very first line.",
            "  - CRITICAL: Use short alphanumeric node IDs (e.g., A, B, C, N1, N2, Root, Step1, Step2, Dec1).",
            '  - ALWAYS quote every node label in double quotes: `A["Start Process"]`, `D{"Is Valid?"}`, `B(["Result"])`.',
            "  - NEVER use dictionary indexing or single quotes inside brackets (e.g. NEVER `Category['...']` or `['...']`).",
            "  - NEVER include Markdown headings (`#`, `##`, `###`) or bullet points inside the ```mermaid fence.",
            "  - Keep labels concise (2-6 words). Connect EVERY node cleanly with zero orphan nodes.",
            "  - For classification questions, generate a clean hierarchical tree (e.g., Root --> C1[\"Category 1\"]).",
            "  - For algorithms or workflows, show true conditional branches (`-->|Yes|` / `-->|No|`) and loop-back / backtracking edges when applicable.",
            "  - Accompany the diagram with a concise bulleted explanation citing [EV-k].",
        ])

    return "\n".join(sections)


def _normalize_or_validate_mermaid(
    raw_answer: str,
    query: str,
) -> tuple[str, List[str]]:
    """Sanitize Mermaid blocks in raw_answer and return any validation error strings."""
    blocks = extract_mermaid_blocks(raw_answer)
    if not blocks:
        return raw_answer, []

    q_low = (query or "").lower()
    req_branches = any(w in q_low for w in ("backtrack", "coloring", "algorithm", "decision", "branch", "loop", "if "))
    req_cycle = any(w in q_low for w in ("backtrack", "loop", "retry", "iterative", "recursive"))

    all_errors: List[str] = []
    # Rebuild markdown replacing blocks with sanitized versions
    parts: List[str] = []
    cursor = 0
    for start, end, raw_code in blocks:
        res = validate_mermaid_diagram(
            raw_code,
            require_decision_branches=req_branches if "flowchart" in raw_code.lower() or "graph" in raw_code.lower() else False,
            require_cycle=req_cycle if "flowchart" in raw_code.lower() or "graph" in raw_code.lower() else False,
        )
        if not res.valid:
            all_errors.extend(res.errors)
        parts.append(raw_answer[cursor:start])
        parts.append(f"```mermaid\n{res.sanitized_code}\n```")
        cursor = end
    parts.append(raw_answer[cursor:])
    return "".join(parts), all_errors


class GroundedRAGService:
    """Answers user questions strictly from retrieved PostgreSQL evidence and visual assets."""

    async def answer_question(
        self,
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        query: str,
        subject_id: Optional[uuid.UUID] = None,
        document_id: Optional[uuid.UUID] = None,
        document_version_id: Optional[uuid.UUID] = None,
        conversation: Optional[Sequence[Dict[str, str]]] = None,
        gemini_api_key: Optional[str] = None,
        groq_api_key: Optional[str] = None,
    ) -> RAGQueryResult:
        retrieved, intent = await retrieval_service.retrieve(
            session,
            user_id=user_id,
            query=query,
            subject_id=subject_id,
            document_id=document_id,
            document_version_id=document_version_id,
        )

        if intent.syllabus_not_found:
            avail_list = ", ".join(intent.available_filenames) if intent.available_filenames else "None"
            return RAGQueryResult(
                answer=(
                    "No syllabus document appears to be uploaded in this subject workspace.\n\n"
                    f"**Uploaded documents found:** {avail_list}\n\n"
                    "Please upload the course syllabus document (PDF, DOCX, or TXT) to retrieve the module-wise syllabus."
                ),
                confidence="Low",
                insufficient_evidence=True,
                citations=[],
                visual_assets=[],
                is_visual_query=intent.is_visual,
            )

        if not retrieved:
            return RAGQueryResult(
                answer=INSUFFICIENT_EVIDENCE_MESSAGE,
                confidence="Low",
                insufficient_evidence=True,
                citations=[],
                visual_assets=[],
                is_visual_query=intent.is_visual,
            )

        # Build context block with explicit [EV-k] evidence identifiers
        context_blocks: List[str] = []
        for idx, ev in enumerate(retrieved):
            loc_parts = []
            if ev.page_number is not None:
                loc_parts.append(f"Page {ev.page_number}")
            if ev.slide_number is not None:
                loc_parts.append(f"Slide {ev.slide_number}")
            loc_str = ", ".join(loc_parts) if loc_parts else "Document Body"
            context_blocks.append(
                f"[EV-{idx + 1}] Source: {ev.document_filename} | {loc_str} | Type: {ev.element_type} | Origin: {ev.source_origin}\n"
                f"{ev.content}"
            )

        history_str = ""
        if conversation:
            recent = list(conversation)[-6:]
            lines = []
            for msg in recent:
                role = "User" if msg.get("role") == "user" else "Assistant"
                text = (msg.get("text") or msg.get("content") or "").strip()
                if text:
                    lines.append(f"{role}: {text}")
            if lines:
                history_str = "RECENT CONVERSATION:\n" + "\n".join(lines) + "\n\n"

        # Load relevant visual assets for multimodal inspection when visual query or visual evidence exists
        images_payload: List[Dict[str, Any]] = []
        selected_visuals: List[RetrievedVisualAsset] = []
        seen_va_ids: set[uuid.UUID] = set()

        for ev in retrieved:
            va = ev.visual_asset
            if va is None or va.asset_id in seen_va_ids:
                continue
            # Include visual assets when query is visual OR evidence is a figure/diagram/ocr_page/uploaded_image
            should_include_visual = (
                intent.is_visual
                or intent.target_page is not None
                or intent.target_slide is not None
                or ev.element_type in ("diagram", "figure", "chart", "image", "ocr_page")
                or ev.source_origin in ("vision", "ocr")
            )
            if not should_include_visual:
                continue
            seen_va_ids.add(va.asset_id)
            selected_visuals.append(va)

        # Prioritize non-page-render assets (cropped figures/diagrams/uploaded images) for vision prompt
        ordered_visuals = sorted(
            selected_visuals,
            key=lambda a: (0 if a.asset_type != "page_render" else 1),
        )
        for va in ordered_visuals[:2]:
            try:
                # Lookup storage_key from DB model via session
                from app.models.entities import VisualAsset as VisualAssetModel

                va_row = await session.get(VisualAssetModel, va.asset_id)
                if va_row and storage_adapter.exists(va_row.storage_key):
                    raw_img = await storage_adapter.read_bytes(va_row.storage_key)
                    images_payload.append({"mime_type": va.mime_type, "data": raw_img})
            except Exception as exc:
                logger.debug(f"Could not load visual asset {va.asset_id} for VQA: {exc}")

        formatting_rules = _build_formatting_instructions(intent, query)
        prompt = (
            "You are AskMyNotes Studio, an evidence-first academic document intelligence assistant.\n\n"
            "STRICT GROUNDING & CITATION RULES:\n"
            "1. Answer ONLY using the provided [EV-k] evidence blocks"
            + (" and the attached original document visual(s)." if images_payload else ".") + "\n"
            "2. Cite supporting facts inline using ONLY the exact tags [EV-1], [EV-2], etc. from the list below.\n"
            "3. NEVER invent filenames, page numbers, slide numbers, or [EV-k] tags that are not listed below.\n"
            "4. If the provided evidence is insufficient to answer fully, give only the partial answer supported by evidence and clearly state what is missing.\n"
            "5. If visual images are attached, describe their actual visible components, labels, flow, or values accurately.\n\n"
            f"{formatting_rules}\n\n"
            f"{history_str}"
            "RETRIEVED EVIDENCE:\n"
            + "\n\n".join(context_blocks)
            + f"\n\nUSER QUESTION:\n{query}\n\n"
            "Provide a clear, structured markdown answer with inline [EV-k] citations:"
        )

        try:
            ai_resp = await ai_cascade.generate(
                prompt,
                images=images_payload if images_payload else None,
                gemini_api_key=gemini_api_key,
                groq_api_key=groq_api_key,
            )
            raw_answer = ai_resp.text
            provider = ai_resp.provider
            model = ai_resp.model

            # Validate any generated Mermaid diagrams and perform 1 targeted repair retry if malformed
            raw_answer, diagram_errors = _normalize_or_validate_mermaid(raw_answer, query)
            if diagram_errors:
                logger.info(f"Mermaid validation issues detected ({diagram_errors}); retrying diagram generation once")
                repair_prompt = (
                    "Repair the Mermaid diagram syntax and structural flow in the answer below.\n"
                    f"VALIDATION ERRORS: {'; '.join(diagram_errors)}\n"
                    "Keep all factual claims and valid [EV-k] citations intact, quote all labels containing spaces or punctuation "
                    "(e.g., A[\"Step\"], D{\"Decision?\"}), ensure decision diamonds branch properly and connect every node.\n\n"
                    f"PREVIOUS ANSWER:\n{raw_answer}\n\nREPAIRED ANSWER:"
                )
                try:
                    retry_resp = await ai_cascade.generate(
                        repair_prompt,
                        gemini_api_key=gemini_api_key,
                        groq_api_key=groq_api_key,
                    )
                    repaired_answer, _ = _normalize_or_validate_mermaid(retry_resp.text, query)
                    if repaired_answer.strip():
                        raw_answer = repaired_answer
                        provider = retry_resp.provider
                        model = retry_resp.model
                except Exception as retry_exc:
                    logger.debug(f"Mermaid repair retry failed cleanly: {retry_exc}")

                # If still invalid after retry, replace with deterministic fallback or clean explanation
                _, remaining_errors = _normalize_or_validate_mermaid(raw_answer, query)
                if remaining_errors:
                    req_diag, diag_kind, _ = classify_diagram_intent(query)
                    det_fallback = generate_deterministic_fallback_diagram(query, raw_answer, diag_kind)
                    if det_fallback and validate_mermaid_diagram(det_fallback).valid:
                        raw_answer = re.sub(r"```mermaid[\s\S]*?```", f"```mermaid\n{det_fallback}\n```", raw_answer)
                    else:
                        raw_answer = re.sub(
                            r"```mermaid[\s\S]*?```",
                            "> *An accurate diagram could not be generated for this explanation. You can still view the written answer.*",
                            raw_answer,
                        )
        except Exception as exc:
            logger.warning(f"AI cascade unavailable during RAG synthesis, returning grounded excerpt fallback: {exc}")
            req_diag, diag_kind, _ = classify_diagram_intent(query)
            det_fallback = None
            if req_diag and retrieved:
                grounded_sample = "\n".join(ev.content for ev in retrieved[:4])
                det_fallback = generate_deterministic_fallback_diagram(query, grounded_sample, diag_kind)

            # Graceful evidence-only fallback when no AI key / Ollama is reachable
            fallback_snippets: List[str] = []
            for ev in retrieved[:3]:
                cleaned_snippet = clean_qa_snippet(ev.content)
                excerpt = truncate_at_boundary(cleaned_snippet, 260)
                if not excerpt:
                    continue
                loc = (
                    f"Page {ev.page_number}"
                    if ev.page_number is not None
                    else (f"Slide {ev.slide_number}" if ev.slide_number is not None else "Excerpt")
                )
                fallback_snippets.append(f"- **{loc}** ({ev.document_filename}): {excerpt}")

            raw_answer = (
                "AI synthesis is currently unavailable. Here are the most relevant grounded excerpts from your documents:\n\n"
                + ("\n".join(fallback_snippets) if fallback_snippets else "No readable text excerpts were retrieved.")
            )
            if det_fallback and validate_mermaid_diagram(det_fallback).valid:
                raw_answer += f"\n\n```mermaid\n{det_fallback}\n```"

            provider = "evidence_fallback"
            model = "retrieval_only"

        allowed_doc_ids = {ev.document_id for ev in retrieved}
        allowed_ver_ids = {ev.document_version_id for ev in retrieved}
        cleaned_answer, citations, rejected = validate_and_bind_citations(
            raw_answer,
            retrieved,
            allowed_document_ids=allowed_doc_ids,
            allowed_version_ids=allowed_ver_ids,
        )

        # Compute meaningful confidence from retrieval scores & citation validation
        top_score = retrieved[0].score if retrieved else 0.0
        avg_score = sum(c.score for c in citations) / len(citations) if citations else top_score
        if avg_score >= 0.45 and len(citations) >= 1:
            confidence = "High"
        elif avg_score >= 0.22 and len(citations) >= 1:
            confidence = "Medium"
        else:
            confidence = "Low"

        from app.services.xai import generate_explainable_citation_summary

        is_insufficient = len(citations) == 0 and bool(rejected)
        final_answer = cleaned_answer or INSUFFICIENT_EVIDENCE_MESSAGE

        xai_summary = generate_explainable_citation_summary(
            query=query,
            answer=final_answer,
            citations=citations,
            confidence=confidence,
            insufficient_evidence=is_insufficient,
            rejected_citations=rejected,
        )

        return RAGQueryResult(
            answer=final_answer,
            confidence=confidence,
            insufficient_evidence=is_insufficient,
            citations=citations,
            visual_assets=ordered_visuals[:4],
            rejected_citations=rejected,
            provider=provider,
            model=model,
            is_visual_query=intent.is_visual,
            explainable_citation=xai_summary,
        )


rag_service = GroundedRAGService()

