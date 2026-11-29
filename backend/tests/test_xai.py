"""Tests for Explainable AI (XAI) Citation and Provenance Summary Layer."""

import uuid
from app.services.rag import ValidatedCitation
from app.services.xai import (
    DocumentSourceGroup,
    ExplainableCitationSummary,
    generate_explainable_citation_summary,
)


def test_xai_summary_single_document_grouping():
    doc_id = uuid.uuid4()
    ver_id = uuid.uuid4()
    c1 = ValidatedCitation(
        evidence_id=uuid.uuid4(),
        document_id=doc_id,
        document_version_id=ver_id,
        filename="CS401_Syllabus.pdf",
        page_number=1,
        slide_number=None,
        element_id="el-1",
        element_type="text",
        source_origin="native",
        bounding_box=None,
        excerpt="Module 1: Search algorithms.",
        score=0.9,
        citation_tag="EV-1",
    )
    c2 = ValidatedCitation(
        evidence_id=uuid.uuid4(),
        document_id=doc_id,
        document_version_id=ver_id,
        filename="CS401_Syllabus.pdf",
        page_number=3,
        slide_number=None,
        element_id="el-2",
        element_type="text",
        source_origin="native",
        bounding_box=None,
        excerpt="Module 2: Informed search & A*.",
        score=0.85,
        citation_tag="EV-2",
    )

    summary = generate_explainable_citation_summary(
        query="Tell me the syllabus",
        answer="Here is the syllabus covering search [EV-1] and informed search [EV-2].",
        citations=[c1, c2],
        confidence="High",
        insufficient_evidence=False,
    )

    assert summary.total_documents == 1
    assert summary.total_passages == 2
    assert summary.confidence_level == "High"
    assert "1 document" in summary.summary_text
    assert "2 relevant passages" in summary.summary_text
    assert len(summary.sources) == 1
    assert summary.sources[0].filename == "CS401_Syllabus.pdf"
    assert summary.sources[0].page_range == "Pages 1–3"
    assert summary.sources[0].passage_count == 2
    assert summary.sources[0].coverage_status == "supported"
    assert summary.has_unstated_aspects is False


def test_xai_summary_multi_document_and_unstated_aspects():
    doc1 = uuid.uuid4()
    doc2 = uuid.uuid4()
    ver1 = uuid.uuid4()
    ver2 = uuid.uuid4()
    c1 = ValidatedCitation(
        evidence_id=uuid.uuid4(),
        document_id=doc1,
        document_version_id=ver1,
        filename="Lecture1.pdf",
        page_number=4,
        slide_number=None,
        element_id="el-1",
        element_type="text",
        source_origin="native",
        bounding_box=None,
        excerpt="Gradient descent updates weights.",
        score=0.92,
        citation_tag="EV-1",
    )
    c2 = ValidatedCitation(
        evidence_id=uuid.uuid4(),
        document_id=doc2,
        document_version_id=ver2,
        filename="Textbook.pdf",
        page_number=12,
        slide_number=None,
        element_id="el-2",
        element_type="text",
        source_origin="ocr",
        bounding_box=None,
        excerpt="Learning rate hyperparameter alpha.",
        score=0.88,
        citation_tag="EV-2",
    )

    summary = generate_explainable_citation_summary(
        query="What is the learning rate and time complexity?",
        answer="Gradient descent updates weights [EV-1] using learning rate [EV-2]. Time complexity is not stated in document.",
        citations=[c1, c2],
        confidence="Medium",
        insufficient_evidence=False,
    )

    assert summary.total_documents == 2
    assert summary.total_passages == 2
    assert "2 documents" in summary.summary_text
    assert summary.has_unstated_aspects is True
    assert any(ind["status"] == "unstated" for ind in summary.coverage_indicators)
    assert len(summary.sources) == 2


def test_xai_summary_insufficient_evidence_never_invents_sources():
    summary = generate_explainable_citation_summary(
        query="What is quantum tunneling?",
        answer="Insufficient evidence in uploaded documents.",
        citations=[],
        confidence="Low",
        insufficient_evidence=True,
    )

    assert summary.total_documents == 0
    assert summary.total_passages == 0
    assert summary.confidence_level == "Low"
    assert "No verified document evidence" in summary.summary_text
    assert len(summary.sources) == 0
    assert summary.has_unstated_aspects is True
