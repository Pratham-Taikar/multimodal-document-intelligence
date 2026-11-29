"""Explainable AI (XAI) Citation and Provenance Summary Service."""

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional
import uuid

from app.services.rag import ValidatedCitation


@dataclass
class DocumentSourceGroup:
    document_id: str
    filename: str
    page_range: str
    passage_count: int
    coverage_status: str  # "supported" | "partial" | "unstated"
    citation_tags: List[str]
    excerpts: List[str]


@dataclass
class ExplainableCitationSummary:
    total_documents: int
    total_passages: int
    confidence_level: str
    summary_text: str
    explanation: str
    coverage_indicators: List[Dict[str, str]]
    sources: List[DocumentSourceGroup]
    has_unstated_aspects: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def generate_explainable_citation_summary(
    query: str,
    answer: str,
    citations: List[ValidatedCitation],
    confidence: str,
    insufficient_evidence: bool,
    rejected_citations: Optional[List[str]] = None,
) -> ExplainableCitationSummary:
    """
    Construct a concise, transparent XAI provenance summary grouping citations
    by document and page/slide ranges, evaluating evidence coverage, and explaining
    why the answer is supported without fabricating references.
    """
    rejected_citations = rejected_citations or []

    if insufficient_evidence or not citations:
        return ExplainableCitationSummary(
            total_documents=0,
            total_passages=0,
            confidence_level="Low",
            summary_text="No verified document evidence was found to support this answer.",
            explanation="The requested information could not be grounded in your uploaded documents.",
            coverage_indicators=[{"topic": "Requested Query", "status": "unstated"}],
            sources=[],
            has_unstated_aspects=True,
        )

    # Group citations by document_id
    docs_map: Dict[str, List[ValidatedCitation]] = {}
    for c in citations:
        key = str(c.document_id)
        docs_map.setdefault(key, []).append(c)

    sources: List[DocumentSourceGroup] = []
    doc_filenames: List[str] = []

    for doc_id_str, group in docs_map.items():
        fname = group[0].filename or "Document"
        doc_filenames.append(fname)
        pages = sorted(list({c.page_number for c in group if c.page_number is not None}))
        slides = sorted(list({c.slide_number for c in group if c.slide_number is not None}))

        if pages:
            page_range = f"Page {pages[0]}" if len(pages) == 1 else f"Pages {pages[0]}–{pages[-1]}"
        elif slides:
            page_range = f"Slide {slides[0]}" if len(slides) == 1 else f"Slides {slides[0]}–{slides[-1]}"
        else:
            page_range = "Section / Full Document"

        coverage_status = (
            "supported"
            if all(c.validation_status == "verified" for c in group)
            else "partial"
        )

        excerpts = [
            (c.excerpt[:150] + "..." if len(c.excerpt) > 150 else c.excerpt)
            for c in group
        ]

        sources.append(
            DocumentSourceGroup(
                document_id=doc_id_str,
                filename=fname,
                page_range=page_range,
                passage_count=len(group),
                coverage_status=coverage_status,
                citation_tags=[c.citation_tag for c in group],
                excerpts=excerpts,
            )
        )

    total_docs = len(sources)
    total_passages = len(citations)

    doc_noun = "1 document" if total_docs == 1 else f"{total_docs} documents"
    passage_noun = "1 relevant passage" if total_passages == 1 else f"{total_passages} relevant passages"
    summary_text = f"Your answer is supported by {doc_noun} and {passage_noun}."

    joined_names = ", ".join(doc_filenames[:2]) + (
        f" and {len(doc_filenames) - 2} other(s)" if len(doc_filenames) > 2 else ""
    )
    explanation = f"Grounded evidence extracted from {joined_names} directly substantiates the key findings and concepts presented in this answer."

    coverage_indicators: List[Dict[str, str]] = [
        {"topic": "Core Subject Claims", "status": "supported"}
    ]

    has_unstated = False
    ans_lower = (answer or "").lower()
    if any(
        phrase in ans_lower
        for phrase in ("not stated in paper", "not stated in document", "not mentioned", "not provided in notes")
    ):
        coverage_indicators.append({"topic": "Unstated Constraints / Missing Details", "status": "unstated"})
        has_unstated = True

    if rejected_citations:
        coverage_indicators.append({"topic": "Tangential Context", "status": "partial"})

    return ExplainableCitationSummary(
        total_documents=total_docs,
        total_passages=total_passages,
        confidence_level=confidence or "Medium",
        summary_text=summary_text,
        explanation=explanation,
        coverage_indicators=coverage_indicators,
        sources=sources,
        has_unstated_aspects=has_unstated,
    )

