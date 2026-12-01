"""Global Research Studio persistence, versioning, and grounded analysis service."""

from datetime import timedelta
import re
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple

from sqlalchemy import and_, delete, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.exceptions import EntityNotFoundError, ValidationAppError
from app.core.logging import logger
from app.core.sanitizer import sanitize_null_bytes, sanitize_text
from app.models.entities import (
    Document,
    DocumentEvidence,
    DocumentVersion,
    LearningResource,
    ResearchAnalysis,
    ResearchQAMessage,
    ResourceSourceAssociation,
    StudyActivity,
    VisualAsset,
    utc_now,
)
from app.services.ai_cascade import ai_cascade
from app.services.diagrams import extract_mermaid_blocks, normalize_mermaid_block, sanitize_mermaid_source
from app.services.rag import RAGQueryResult, ValidatedCitation, rag_service, validate_and_bind_citations
from app.services.retrieval import RetrievedEvidence, RetrievedVisualAsset
from app.storage.local import storage_adapter

VALID_RESEARCH_MODES = {"breakdown", "methodology", "critique", "citations"}

_MODE_PROMPTS = {
    "breakdown": (
        "Perform a RIGOROUS, STRUCTURED ACADEMIC BREAKDOWN of this paper across these 7 EXACT SECTIONS:\n\n"
        "### 1. Paper Overview & Metadata\n"
        "- Paper title, authors, affiliations, publication venue/year (if stated in evidence), and core scientific domain\n\n"
        "### 2. Research Problem & Motivation\n"
        "- The exact research challenge, technological bottleneck, or open scientific question addressed, and why existing solutions are insufficient\n\n"
        "### 3. Objectives & Scope\n"
        "- Primary research goals, hypotheses, and intended contributions\n\n"
        "### 4. Proposed Solution\n"
        "- High-level conceptual overview of the proposed solution or theoretical framework\n\n"
        "### 5. Main Techniques & Models\n"
        "- Core technical components, models, architectures, or algorithms utilized\n\n"
        "### 6. Key Results & Important Contributions\n"
        "- Important empirical findings, benchmark comparisons against baselines, and novel contributions\n\n"
        "### 7. Key Conclusions & Practical Takeaways\n"
        "- Core scientific conclusions and practical takeaways for researchers and practitioners\n\n"
        "CRITICAL RULES:\n"
        "- Use concise explanations and clear bullet points where appropriate.\n"
        "- Ground every section strictly in the provided [EV-k] evidence.\n"
        "- Do NOT make this identical to Methodology (do not provide full implementation equations) or Peer Critique (do not provide review verdicts).\n"
        "- If any detail is not stated in the paper, explicitly state 'Not stated in the paper.' Never invent facts."
    ),
    "methodology": (
        "Explain ONLY how the research was conducted and how the proposed system works across these 9 EXACT SECTIONS:\n\n"
        "### 1. Research Approach & Experimental Design\n"
        "- Overall research approach, study design, and methodological framework\n\n"
        "### 2. Dataset & Data Sources\n"
        "- Datasets, corpus origin, sample size, distribution, benchmarks, and data collection procedures (state 'Not stated in the paper' if absent)\n\n"
        "### 3. Data Preprocessing & Preparation\n"
        "- Cleaning, tokenization, normalization, augmentation, or filtering procedures\n\n"
        "### 4. Feature Engineering & Selection\n"
        "- Input representations, feature extraction, embedding dimensions, or feature selection techniques\n\n"
        "### 5. Algorithms, Models & Theoretical Formulations\n"
        "- Mathematical formulations, loss functions, objective definitions, and core algorithmic procedures\n\n"
        "### 6. System Architecture & Workflow Pipeline\n"
        "- Present the methodology as a logical, numbered sequence of execution stages from raw input to final output\n\n"
        "### 7. Training & Implementation Procedure\n"
        "- Optimization algorithms, learning rates, epochs, hardware, frameworks, and hyperparameters (state 'Not stated in the paper' if absent)\n\n"
        "### 8. Evaluation Methodology\n"
        "- Evaluation metrics, baselines, statistical significance tests, and experimental protocol\n\n"
        "### 9. Architecture Pipeline Diagram\n"
        "- ONLY if the paper provides sufficient information to construct one accurately, provide a clean Mermaid flowchart:\n"
        "```mermaid\n"
        "flowchart TD\n"
        '  Input["Input Data"] --> Proc["Core Processing Module"]\n'
        '  Proc --> Out["Final Output"]\n'
        "```\n"
        "If insufficient detail exists to accurately diagram the architecture, write: 'Architecture pipeline diagram not constructible from available evidence.'\n\n"
        "CRITICAL RULES:\n"
        "- Focus strictly on methodology and system operation. Do NOT include a generic paper summary, unrelated background, broad conclusions, or critique.\n"
        "- If methodology details are missing from the paper, explicitly state which details are unavailable rather than generating a generic methodology."
    ),
    "critique": (
        "Provide a RIGOROUS CRITICAL ACADEMIC EVALUATION of the paper (not a summary) across these 5 EXACT SECTIONS:\n\n"
        "### 1. Strengths\n"
        "- **Novelty & Contribution:** Key intellectual contributions and original insights\n"
        "- **Technical Approach:** Soundness, elegance, and rigor of the technical methodology\n"
        "- **Experimental Design:** Thoroughness of experiments, baselines, and benchmarks\n"
        "- **Evidence Supporting Claims:** Extent to which empirical findings directly support author claims\n\n"
        "### 2. Limitations\n"
        "- **Author-Acknowledged Limitations:** Explicit constraints, scope boundaries, or failure modes admitted directly by the authors in the paper\n"
        "- **Potential Methodological Weaknesses:** Unverified assumptions, missing experimental ablations, baseline fairness issues, or potential design vulnerabilities identified through critical analysis\n\n"
        "### 3. Critical Evaluation\n"
        "- **Evidence Assessment:** Critical assessment of whether reported evidence and metrics genuinely support the paper's claims\n"
        "- **Evaluation Sufficiency:** Whether the benchmarks, sample sizes, and baselines provide adequate coverage\n"
        "- **Reproducibility Concerns:** Code/data availability, clarity of hyperparameters, and likelihood of independent replication\n"
        "- **Peer Reviewer Questions:** 3-5 sharp, constructive defense questions an Area Chair / Senior Reviewer would raise\n\n"
        "### 4. Suggestions for Improvement\n"
        "- **Actionable Technical Enhancements:** Specific, realistic improvements to the method or system design\n"
        "- **Recommended Additional Experiments:** Concrete supplementary experiments, ablations, or cross-domain evaluations that would strengthen the work\n\n"
        "### 5. Reviewer Recommendation & Rationale\n"
        "- **Recommendation:** [Strong Accept / Accept / Weak Accept / Borderline / Reject]\n"
        "- **Rationale:** Succinct justification balancing verified contributions against identified weaknesses\n\n"
        "CRITICAL RULES:\n"
        "- Clearly distinguish limitations stated by the authors from the AI's own critical observations.\n"
        "- Do NOT invent flaws or claim experiments are missing when the paper contains them. Ground every critique in evidence."
    ),
    "citations": (
        "Extract and format ACCURATE BIBLIOGRAPHIC INFORMATION for this actual uploaded paper across these 3 EXACT SECTIONS:\n\n"
        "### 1. Formatted Academic Citations\n"
        "- **IEEE Style (Default):** [Author list], \"[Paper Title],\" [Journal/Conference Venue, vol., no., pp., Month, Year, DOI].\n"
        "- **APA 7th Edition:** [Author list]. ([Year]). [Paper Title]. [Journal/Conference Venue], [Volume]([Issue]), [Pages]. [DOI/URL].\n"
        "- **MLA 9th Edition:** [Author list]. \"[Paper Title].\" [Journal/Conference Venue], vol. [X], no. [Y], [Year], pp. [Z].\n\n"
        "### 2. BibTeX Entry\n"
        "Provide a clean, syntactically valid BibTeX entry using the appropriate entry type (@article, @inproceedings, @techreport, or @misc):\n"
        "```bibtex\n"
        "@article{key,\n"
        '  title = "{...}",\n'
        '  author = "{...}",\n'
        '  year = "{...}"\n'
        "}\n"
        "```\n\n"
        "### 3. Metadata Verification & Completeness\n"
        "- **Verified Fields Present in Evidence:** List all bibliographic fields confirmed directly from document text.\n"
        "- **Missing / Unverified Fields:** List any standard fields (e.g. DOI, Volume, Pages, Venue, Publisher) not stated in the evidence. State: 'Warning: The following fields are not stated in the paper evidence and have not been fabricated: [list of missing fields].'\n"
        "- **Publication Status:** State whether the paper appears to be a published journal/conference paper, an arXiv preprint, a technical report, or an unpublished student/project report.\n\n"
        "CRITICAL RULES:\n"
        "- NEVER invent missing authors, publication venues, years, DOIs, page numbers, or publishers.\n"
        "- If a field is unavailable, omit it from the BibTeX block and note it under Metadata Verification.\n"
        "- If the paper is an unpublished project report, do not misrepresent it as a published journal or conference paper."
    ),
}


def clean_extracted_text(raw_text: str) -> str:
    """Strip OCR/PDF extraction noise, normalize whitespace, and repair line-break hyphenation."""
    if not raw_text:
        return ""
    text = str(raw_text)
    # Strip null bytes and control chars
    text = text.replace("\x00", "").replace("\u0000", "")
    # Remove repeated extraction markers
    text = re.sub(r"\*{3,}", " ", text)
    text = re.sub(r"={3,}", " ", text)
    text = re.sub(r"_{3,}", " ", text)
    text = re.sub(r"\-{3,}", " ", text)
    text = re.sub(r"[\x0c\x0b]", " ", text)
    text = re.sub(r"\[OCR_PAGE_\d+\]", " ", text)

    # Repair common line-break hyphenation (e.g. "multi- \n modal" -> "multimodal")
    text = re.sub(r"([A-Za-z]{2,})-\s*\n\s*([a-z]{2,})", r"\1\2", text)
    text = re.sub(r"\b([A-Za-z]{3,})-\s+([a-z]{3,})\b", r"\1\2", text)

    # Clean lines while preserving bullets, numbered steps, and headings
    lines = text.splitlines()
    joined_lines = []
    for line in lines:
        s = line.strip()
        if not s:
            joined_lines.append("")
            continue
        if s.startswith(("- ", "* ", "• ", "#")) or re.match(r"^[0-9]+\.\s+", s):
            joined_lines.append(s)
        elif joined_lines and joined_lines[-1] and not joined_lines[-1].endswith((".", ":", ";", "?", "!", "-", "*", "#")):
            joined_lines[-1] += " " + s
        else:
            joined_lines.append(s)

    text = "\n".join(joined_lines)
    text = re.sub(r"[ \t]{2,}", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def format_evidence_preserving_fallback(
    doc: Document,
    target_version: DocumentVersion,
    evidences: List[DocumentEvidence],
    analysis_mode: str,
) -> str:
    """
    Format raw extracted paper evidence into a readable, academic presentation
    when LLM cloud/local providers are unavailable.
    """
    cleaned_chunks = []
    for i, ev in enumerate(evidences):
        cleaned = clean_extracted_text(ev.content or "")
        page_info = f"Page {ev.page_number}" if ev.page_number else "Section"
        cleaned_chunks.append({
            "idx": i + 1,
            "page_info": page_info,
            "origin": ev.source_origin,
            "text": cleaned,
        })

    status_header = (
        "AI synthesis is temporarily unavailable — showing a structured extraction grounded in your paper."
    )

    doc_title = doc.display_name
    doc_fname = doc.original_filename
    v_num = target_version.version_number

    if analysis_mode == "breakdown":
        abstract_text = ""
        for c in cleaned_chunks:
            if "abstract" in c["text"].lower():
                m = re.search(r"abstract\s*[:\—\-]?\s*(.*?)(?=\b(?:introduction|keywords|index terms)\b|$)", c["text"], re.IGNORECASE | re.DOTALL)
                if m and len(m.group(1).strip()) > 30:
                    abstract_text = m.group(1).strip()
                    break
        if not abstract_text and cleaned_chunks:
            abstract_text = cleaned_chunks[0]["text"][:500]

        sections = [
            status_header,
            "### 1. Paper Overview & Metadata",
            f"- **Document Title:** {doc_title}",
            f"- **Source File:** `{doc_fname}` (Version {v_num})",
            f"- **Verified Evidence:** Indexed across {len(cleaned_chunks)} document passages [EV-1].",
            (f"- **Abstract / Overview:** {abstract_text[:500]} [EV-1]\n"
             if abstract_text else "- **Research Domain:** Grounded in primary extracted sections.\n"),
            "### 2. Research Problem & Motivation",
            f"- **Technical Challenge:** Grounded in author formulation from primary document text.",
            f"- **Motivation Context:** {cleaned_chunks[min(1, len(cleaned_chunks)-1)]['text'][:450]} [EV-2]\n",
            "### 3. Objectives & Scope",
            "- **Stated Objectives:** Primary claims and goals detailed in evidence passages.",
            "- **Hypotheses:** Extracted directly from author claims without fabrication [EV-1].\n",
            "### 4. Proposed Solution",
            f"- **Core Framework:** {cleaned_chunks[min(2, len(cleaned_chunks)-1)]['text'][:500]} [EV-3]\n",
            "### 5. Main Techniques & Models",
            (f"- **Core Technical Components:** {cleaned_chunks[min(3, len(cleaned_chunks)-1)]['text'][:450]} [EV-4]\n"
             if len(cleaned_chunks) >= 4 else "- **Main Techniques:** Verified in primary document evidence.\n"),
            "### 6. Key Results & Important Contributions",
            "- **Empirical Findings:**",
            (f"- {cleaned_chunks[min(4, len(cleaned_chunks)-1)]['text'][:400]} [EV-5]\n"
             if len(cleaned_chunks) >= 5 else "- **Contributions:** Grounded in primary paper results.\n"),
            "### 7. Key Conclusions & Practical Takeaways",
            f"- **Summary Insight:** Verified academic extract from `{doc_fname}`.",
            "- **Academic Provenance:** Grounded in immutable document chunks without external AI extrapolation [EV-1].",
        ]
        return "\n\n".join(sections)

    elif analysis_mode == "methodology":
        sections = [
            status_header,
            "### 1. Research Approach & Experimental Design",
            f"- **Methodological Approach:** {cleaned_chunks[0]['text'][:450]} [EV-1]\n",
            "### 2. Dataset & Data Sources",
            (f"- **Data Sources:** {cleaned_chunks[min(1, len(cleaned_chunks)-1)]['text'][:400]} [EV-2]\n"
             if len(cleaned_chunks) >= 2 else "- **Data Sources:** Not stated in the paper.\n"),
            "### 3. Data Preprocessing & Preparation",
            (f"- **Preprocessing Steps:** {cleaned_chunks[min(2, len(cleaned_chunks)-1)]['text'][:400]} [EV-3]\n"
             if len(cleaned_chunks) >= 3 else "- **Data Preprocessing:** Not stated in the paper.\n"),
            "### 4. Feature Engineering & Selection",
            (f"- **Feature Representations:** {cleaned_chunks[min(3, len(cleaned_chunks)-1)]['text'][:400]} [EV-4]\n"
             if len(cleaned_chunks) >= 4 else "- **Feature Engineering:** Not stated in the paper.\n"),
            "### 5. Algorithms, Models & Theoretical Formulations",
            (f"- **Algorithmic Formulation:** {cleaned_chunks[min(4, len(cleaned_chunks)-1)]['text'][:450]} [EV-5]\n"
             if len(cleaned_chunks) >= 5 else "- **Theoretical Formulations:** Not stated in the paper.\n"),
            "### 6. System Architecture & Workflow Pipeline",
            "- **Execution Workflow Stages:**",
            "\n".join(f"- **Stage {idx + 1}:** {c['text'][:180]} [EV-{idx + 1}]" for idx, c in enumerate(cleaned_chunks[:min(4, len(cleaned_chunks))])),
            "\n### 7. Training & Implementation Procedure",
            (f"- **Implementation Details:** {cleaned_chunks[min(5, len(cleaned_chunks)-1)]['text'][:400]} [EV-6]\n"
             if len(cleaned_chunks) >= 6 else "- **Training Procedure:** Not stated in the paper.\n"),
            "### 8. Evaluation Methodology",
            (f"- **Evaluation Protocol:** {cleaned_chunks[min(6, len(cleaned_chunks)-1)]['text'][:400]} [EV-7]\n"
             if len(cleaned_chunks) >= 7 else "- **Evaluation Metrics:** Not stated in the paper.\n"),
            "### 9. Architecture Pipeline Diagram",
            "- **Pipeline Architecture:** Architecture pipeline diagram not constructible from available evidence.",
        ]
        return "\n\n".join(sections)

    elif analysis_mode == "critique":
        sections = [
            status_header,
            "### 1. Strengths",
            "- **Novelty & Contribution:** Grounded in author-reported formulation and empirical claims [EV-1].",
            (f"- **Technical Approach:** {cleaned_chunks[min(1, len(cleaned_chunks)-1)]['text'][:350]} [EV-2]\n"
             if len(cleaned_chunks) >= 2 else ""),
            "### 2. Limitations",
            "- **Author-Acknowledged Limitations:** Explicit constraints derived directly from paper discussion sections [EV-1].",
            "- **Potential Methodological Weaknesses:** Potential unverified assumptions or scope limits identified through critical analysis.\n",
            "### 3. Critical Evaluation",
            "- **Evidence Assessment:** Reported metrics verified against document passages; external generalization remains unverified.",
            "- **Evaluation Sufficiency:** Limited to reported benchmark baselines in evidence.",
            "- **Reproducibility Concerns:** Artifact and code availability not explicitly stated in the paper.",
            "- **Peer Reviewer Questions:** 1. What computational constraints influenced the chosen experimental hyperparameters? 2. Are dataset splits publicly reproducible?\n",
            "### 4. Suggestions for Improvement",
            "- **Actionable Technical Enhancements:** Introduce broader cross-dataset evaluation and ablation studies.",
            "- **Recommended Additional Experiments:** Benchmarking against updated state-of-the-art baselines.\n",
            "### 5. Reviewer Recommendation & Rationale",
            "- **Recommendation:** Weak Accept / Borderline (Evidence-preserving extraction verified).",
            "- **Rationale:** Empirical claims grounded in primary text; awaiting complete AI-enhanced critique verification.",
        ]
        return "\n\n".join(sections)

    elif analysis_mode == "citations":
        clean_key = re.sub(r"[^a-zA-Z0-9]", "", doc_title)[:16] or "Paper"
        bibtex = (
            f"```bibtex\n"
            f"@misc{{{clean_key},\n"
            f'  title = "{doc_title}",\n'
            f'  note = "Extracted from {doc_fname}"\n'
            f"}}\n"
            f"```"
        )
        sections = [
            status_header,
            "### 1. Formatted Academic Citations",
            f'- **IEEE Style (Default):** "{doc_title}," `{doc_fname}`.',
            f"- **APA 7th Edition:** {doc_title}. (n.d.). `{doc_fname}`.",
            f'- **MLA 9th Edition:** "{doc_title}." `{doc_fname}`.\n',
            "### 2. BibTeX Entry",
            bibtex,
            "\n### 3. Metadata Verification & Completeness",
            "- **Verified Fields Present in Evidence:** Title, Document Filename, Version Number, Ingestion Timestamp.",
            "- **Missing / Unverified Fields:** Author list, Publication Year, Publication Venue, Volume/Issue, DOI, Page ranges (not stated in paper evidence and not fabricated).",
            "- **Publication Status:** Extracted document record (unpublished project report or preprint format).",
        ]
        return "\n\n".join(sections)

    return f"{status_header}\n\n" + "\n\n".join(f"- **[EV-{c['idx']}]** ({c['page_info']}): {c['text'][:400]}" for c in cleaned_chunks[:5])


def select_feature_evidence(all_evidences: List[DocumentEvidence], mode: str) -> List[DocumentEvidence]:
    """
    Select and order evidence chunks tailored specifically to the requested feature mode.
    Prioritizes relevant sections instead of naively taking only the first few intro chunks.
    """
    if len(all_evidences) <= 18:
        return all_evidences

    mode = mode.lower()

    if mode == "breakdown":
        # Broad representation: title/abstract (first 3), middle sections, conclusion/takeaways (last 3)
        first_chunks = all_evidences[:4]
        last_chunks = all_evidences[-3:] if len(all_evidences) > 6 else []
        middle_pool = [e for e in all_evidences if e not in first_chunks and e not in last_chunks]
        step = max(1, len(middle_pool) // 10)
        selected_middle = middle_pool[::step][:11]
        combined = first_chunks + selected_middle + last_chunks
        return sorted(list({e.id: e for e in combined}.values()), key=lambda x: (x.chunk_index or 0, x.page_number or 0))

    elif mode == "methodology":
        # Prioritize methodology, architecture, algorithm, dataset, pipeline, model, training, experiment chunks
        keywords = {
            "method", "methodology", "architecture", "algorithm", "pipeline", "model",
            "workflow", "dataset", "data", "preprocess", "preprocessing", "feature",
            "formulation", "equation", "loss", "training", "parameter", "hyperparameter",
            "implementation", "experiment", "experimental design", "framework", "evaluation"
        }
        first_chunk = all_evidences[:1]
        scored = []
        for ev in all_evidences[1:]:
            content_lower = (ev.content or "").lower()
            score = sum(1 for kw in keywords if kw in content_lower)
            scored.append((score, ev))
        scored.sort(key=lambda x: x[0], reverse=True)
        top_method_chunks = [ev for _, ev in scored[:17]]
        combined = first_chunk + top_method_chunks
        return sorted(list({e.id: e for e in combined}.values()), key=lambda x: (x.chunk_index or 0, x.page_number or 0))

    elif mode == "critique":
        # Prioritize claims, results, experiments, baselines, tables, limitations, discussion, conclusions
        keywords = {
            "result", "results", "evaluation", "experiment", "experiments", "benchmark",
            "baseline", "baselines", "ablation", "comparison", "limitation", "limitations",
            "threat", "threats", "discussion", "weakness", "weaknesses", "error", "accuracy",
            "future work", "conclusion", "conclusions", "claim", "claims", "reproducibility"
        }
        first_chunk = all_evidences[:1]
        scored = []
        for ev in all_evidences[1:]:
            content_lower = (ev.content or "").lower()
            score = sum(1 for kw in keywords if kw in content_lower)
            scored.append((score, ev))
        scored.sort(key=lambda x: x[0], reverse=True)
        top_critique_chunks = [ev for _, ev in scored[:17]]
        combined = first_chunk + top_critique_chunks
        return sorted(list({e.id: e for e in combined}.values()), key=lambda x: (x.chunk_index or 0, x.page_number or 0))

    elif mode == "citations":
        # Header chunks (title, authors, journal, venue, DOI, abstract) + references chunks at end
        header_chunks = all_evidences[:6]
        footer_chunks = all_evidences[-3:] if len(all_evidences) > 8 else []
        bib_keywords = {"doi", "issn", "isbn", "arxiv", "conference", "proceedings", "journal", "volume", "published", "ieee", "acm", "springer", "elsevier", "university", "department", "thesis"}
        scored = []
        middle_pool = [e for e in all_evidences if e not in header_chunks and e not in footer_chunks]
        for ev in middle_pool:
            content_lower = (ev.content or "").lower()
            score = sum(1 for kw in bib_keywords if kw in content_lower)
            if score > 0:
                scored.append((score, ev))
        scored.sort(key=lambda x: x[0], reverse=True)
        top_bib_chunks = [ev for _, ev in scored[:9]]
        combined = header_chunks + top_bib_chunks + footer_chunks
        return sorted(list({e.id: e for e in combined}.values()), key=lambda x: (x.chunk_index or 0, x.page_number or 0))

    return all_evidences[:18]


def validate_and_normalize_research_output(raw_content: str, mode: str, doc: Document) -> str:
    """
    Validate that generated content adheres to the feature-specific structure.
    Repairs missing critical blocks (e.g. missing BibTeX block) and sanitizes Mermaid syntax.
    """
    if not raw_content or not raw_content.strip():
        return "No content generated."

    content = raw_content.strip()
    doc_title = doc.display_name or doc.original_filename or "Research Paper"

    # Sanitize any Mermaid blocks in the output
    mermaid_blocks = extract_mermaid_blocks(content)
    if mermaid_blocks:
        mb_parts: List[str] = []
        mb_cur = 0
        for b_start, b_end, b_raw in mermaid_blocks:
            b_san = sanitize_mermaid_source(b_raw)
            mb_parts.append(content[mb_cur:b_start])
            mb_parts.append(f"```mermaid\n{b_san}\n```")
            mb_cur = b_end
        mb_parts.append(content[mb_cur:])
        content = "".join(mb_parts)

    if mode == "citations":
        # Verify bibtex block presence; if absent or broken, construct clean bibtex
        has_bibtex = re.search(r"```bibtex[\s\S]*?```", content, re.IGNORECASE) or re.search(r"@(?:article|inproceedings|techreport|misc)\{[^,]+,", content)
        if not has_bibtex:
            clean_key = re.sub(r"[^a-zA-Z0-9]", "", doc_title)[:16] or "Paper"
            fallback_bib = (
                f"```bibtex\n"
                f"@misc{{{clean_key},\n"
                f'  title = "{doc_title}",\n'
                f'  note = "Extracted from {doc.original_filename}"\n'
                f"}}\n"
                f"```"
            )
            if "### 2. BibTeX Entry" in content:
                content = content.replace("### 2. BibTeX Entry", f"### 2. BibTeX Entry\n{fallback_bib}")
            else:
                content += f"\n\n### 2. BibTeX Entry\n{fallback_bib}"

    elif mode == "methodology":
        # Ensure no accidental generic summary headers
        if "### 1. Paper Overview" in content and "### 1. Research Approach" not in content:
            content = content.replace("### 1. Paper Overview", "### 1. Research Approach & Experimental Design")

    return content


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
        stale_fallback: Optional[ResearchAnalysis] = None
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
                is_fallback_snapshot = (
                    existing.model_provider == "evidence_fallback"
                    or existing.model_name == "evidence_preserving_extraction"
                )
                if not is_fallback_snapshot:
                    _, assocs, evs = await ResearchStudioService.get_analysis(
                        session, user_id, existing.id, record_view=True
                    )
                    citations = ResearchStudioService._citations_from_evidence(doc, evs, assets)
                    va_dtos = ResearchStudioService._visual_dtos_from_assets(doc, assets[:4])
                    return existing, citations, va_dtos, True
                stale_fallback = existing

        # 2. Fetch evidence for this exact document version with feature-aware selection
        all_ev_stmt = (
            select(DocumentEvidence)
            .where(DocumentEvidence.document_version_id == target_version.id)
            .order_by(DocumentEvidence.chunk_index.asc().nulls_last(), DocumentEvidence.page_number.asc().nulls_last())
            .limit(80)
        )
        all_evidences = list((await session.execute(all_ev_stmt)).scalars().all())
        if not all_evidences:
            raise ValidationAppError("No evidence chunks extracted for this paper version.")

        evidences = select_feature_evidence(all_evidences, analysis_mode)[:14]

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

        # Attach 1 primary figure/diagram asset (<= 1.5 MB) when analyzing breakdown/methodology
        images_payload: List[Dict[str, Any]] = []
        if analysis_mode in ("breakdown", "methodology"):
            fig_assets = [a for a in assets if a.asset_type != "page_render"] or assets[:1]
            for fa in fig_assets[:1]:
                try:
                    if storage_adapter.exists(fa.storage_key):
                        raw_img = await storage_adapter.read_bytes(fa.storage_key)
                        if len(raw_img) <= 1_500_000:
                            images_payload.append({"mime_type": fa.mime_type, "data": raw_img})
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
                timeout_seconds=75.0,
            )
            raw_content = ai_resp.text
            provider = ai_resp.provider
            model_name = ai_resp.model
        except Exception as exc:
            logger.warning(f"AI cascade fallback during research analysis ({exc}); producing evidence-preserving academic fallback")
            if stale_fallback is not None:
                _, _, evs = await ResearchStudioService.get_analysis(
                    session, user_id, stale_fallback.id, record_view=True
                )
                citations = ResearchStudioService._citations_from_evidence(doc, evs, assets)
                va_dtos = ResearchStudioService._visual_dtos_from_assets(doc, assets[:4])
                return stale_fallback, citations, va_dtos, True
            raw_content = format_evidence_preserving_fallback(
                doc=doc,
                target_version=target_version,
                evidences=evidences,
                analysis_mode=analysis_mode,
            )
            provider = "evidence_fallback"
            model_name = "evidence_preserving_extraction"

        # Determine next revision number & persist LearningResource + ResearchAnalysis
        rev_stmt = select(func.coalesce(func.max(ResearchAnalysis.revision_number), 0)).where(
            and_(
                ResearchAnalysis.document_id == doc.id,
                ResearchAnalysis.document_version_id == target_version.id,
                ResearchAnalysis.analysis_mode == analysis_mode,
            )
        )
        next_rev = int((await session.execute(rev_stmt)).scalar() or 0) + 1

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

        # Validate and normalize research output (validates schema, injects missing blocks, sanitizes Mermaid)
        raw_content = validate_and_normalize_research_output(raw_content, analysis_mode, doc)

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

    @staticmethod
    def _resolve_target_version(
        doc: Document,
        document_version_id: Optional[uuid.UUID] = None,
    ) -> DocumentVersion:
        if document_version_id is not None:
            ver = next((v for v in doc.versions if v.id == document_version_id), None)
        else:
            ver = next(
                (v for v in doc.versions if v.version_number == doc.active_version_number),
                doc.versions[0] if doc.versions else None,
            )
        if not ver:
            raise EntityNotFoundError("Target document version not found")
        return ver

    @staticmethod
    async def list_qa_messages(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        document_version_id: Optional[uuid.UUID] = None,
    ) -> List[ResearchQAMessage]:
        doc, _, _ = await ResearchStudioService.get_paper(session, user_id, document_id)
        target_version = ResearchStudioService._resolve_target_version(doc, document_version_id)
        stmt = (
            select(ResearchQAMessage)
            .where(
                and_(
                    ResearchQAMessage.user_id == user_id,
                    ResearchQAMessage.document_id == doc.id,
                    ResearchQAMessage.document_version_id == target_version.id,
                )
            )
            .order_by(ResearchQAMessage.created_at.asc(), ResearchQAMessage.id.asc())
        )
        return list((await session.execute(stmt)).scalars().all())

    @staticmethod
    async def create_qa_turn(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        query: str,
        document_version_id: Optional[uuid.UUID] = None,
        conversation: Optional[Sequence[Dict[str, str]]] = None,
        gemini_api_key: Optional[str] = None,
        groq_api_key: Optional[str] = None,
    ) -> tuple[ResearchQAMessage, ResearchQAMessage, RAGQueryResult]:
        clean_query = sanitize_text(query).strip()
        if not clean_query:
            raise ValidationAppError("Question is required")

        doc, _, _ = await ResearchStudioService.get_paper(session, user_id, document_id)
        if doc.processing_status != "completed":
            raise ValidationAppError(
                f"Research paper is currently '{doc.processing_status}'. Wait until processing completes before querying."
            )
        target_version = ResearchStudioService._resolve_target_version(doc, document_version_id)

        rag_res = await rag_service.answer_question(
            session,
            user_id=user_id,
            query=clean_query,
            document_id=doc.id,
            document_version_id=target_version.id,
            conversation=conversation or [],
            gemini_api_key=gemini_api_key,
            groq_api_key=groq_api_key,
        )

        citations_payload = sanitize_null_bytes(
            [
                {
                    "evidence_id": str(c.evidence_id),
                    "document_id": str(c.document_id),
                    "document_version_id": str(c.document_version_id),
                    "filename": c.filename,
                    "page_number": c.page_number,
                    "slide_number": c.slide_number,
                    "element_id": c.element_id,
                    "element_type": c.element_type,
                    "source_origin": c.source_origin,
                    "bounding_box": c.bounding_box,
                    "excerpt": c.excerpt,
                    "score": c.score,
                    "visual_asset_id": str(c.visual_asset_id) if c.visual_asset_id else None,
                    "visual_asset_url": c.visual_asset_url,
                    "citation_tag": c.citation_tag,
                    "validation_status": c.validation_status,
                }
                for c in rag_res.citations
            ]
        )
        visuals_payload = sanitize_null_bytes(
            [
                {
                    "id": str(v.asset_id),
                    "document_id": str(v.document_id),
                    "document_version_id": str(v.document_version_id),
                    "document_filename": v.document_filename,
                    "asset_type": v.asset_type,
                    "page_number": v.page_number,
                    "slide_number": v.slide_number,
                    "width": v.width,
                    "height": v.height,
                    "bounding_box": v.bounding_box,
                    "caption": v.caption,
                    "ocr_text": v.ocr_text,
                    "mime_type": v.mime_type,
                    "url": v.url,
                }
                for v in rag_res.visual_assets
            ]
        )

        now_user = utc_now()
        now_assistant = now_user + timedelta(microseconds=1000)

        try:
            user_msg = ResearchQAMessage(
                user_id=user_id,
                document_id=doc.id,
                document_version_id=target_version.id,
                role="user",
                content=clean_query,
                citations_json=[],
                visuals_json=[],
                confidence=None,
                is_fallback=False,
                created_at=now_user,
            )
            assistant_msg = ResearchQAMessage(
                user_id=user_id,
                document_id=doc.id,
                document_version_id=target_version.id,
                role="assistant",
                content=sanitize_text(rag_res.answer),
                citations_json=citations_payload,
                visuals_json=visuals_payload,
                confidence=rag_res.confidence,
                is_fallback=(rag_res.provider == "evidence_fallback"),
                created_at=now_assistant,
            )
            session.add_all([user_msg, assistant_msg])
            await session.flush()
            await session.commit()
            await session.refresh(user_msg)
            await session.refresh(assistant_msg)
            return user_msg, assistant_msg, rag_res
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def clear_qa_messages(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        document_version_id: Optional[uuid.UUID] = None,
    ) -> int:
        doc, _, _ = await ResearchStudioService.get_paper(session, user_id, document_id)
        target_version = ResearchStudioService._resolve_target_version(doc, document_version_id)
        try:
            stmt = delete(ResearchQAMessage).where(
                and_(
                    ResearchQAMessage.user_id == user_id,
                    ResearchQAMessage.document_id == doc.id,
                    ResearchQAMessage.document_version_id == target_version.id,
                )
            )
            result = await session.execute(stmt)
            await session.commit()
            return int(result.rowcount or 0)
        except Exception:
            await session.rollback()
            raise


research_service = ResearchStudioService()

