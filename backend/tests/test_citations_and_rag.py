"""Tests for Evidence-First Citations, Retrieval Thresholds, Validation, and Cross-User Isolation."""

import io
import uuid
import pytest
import pymupdf
from httpx import AsyncClient

from app.db.session import async_session_factory
from app.models.entities import DocumentEvidence, User
from app.services.ai_cascade import AIResponse, ai_cascade
from app.services.rag import INSUFFICIENT_EVIDENCE_MESSAGE, validate_and_bind_citations
from app.services.retrieval import RetrievedEvidence


def _pdf_with_pages(pages: list[str]) -> bytes:
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        page.insert_text((72, 72), text, fontsize=12)
    raw = doc.tobytes()
    doc.close()
    return raw


@pytest.fixture
async def rag_users():
    u1 = User(id=uuid.uuid4(), email=f"rag_a_{uuid.uuid4().hex[:6]}@test.local", name="RAG User A")
    u2 = User(id=uuid.uuid4(), email=f"rag_b_{uuid.uuid4().hex[:6]}@test.local", name="RAG User B")
    async with async_session_factory() as session:
        session.add_all([u1, u2])
        await session.commit()
        await session.refresh(u1)
        await session.refresh(u2)
    return u1, u2


@pytest.mark.asyncio
async def test_citation_validation_rejects_fabricated_tags_without_substitution():
    ev_id = uuid.uuid4()
    doc_id = uuid.uuid4()
    ver_id = uuid.uuid4()
    retrieved = [
        RetrievedEvidence(
            evidence_id=ev_id,
            document_id=doc_id,
            document_version_id=ver_id,
            document_filename="lecture.pdf",
            chunk_index=0,
            page_number=2,
            slide_number=None,
            element_id="p2_blk_1",
            element_type="text_block",
            source_origin="native",
            content="Amdahl's law limits parallel speedup based on the serial fraction.",
            bounding_box={"x0": 0.1, "y0": 0.1, "x1": 0.9, "y1": 0.2, "normalized": True},
            score=0.82,
            lexical_score=0.9,
            semantic_score=0.72,
        )
    ]

    # Case 1: Mix of valid [EV-1] and hallucinated [EV-99]
    cleaned, cits, rejected = validate_and_bind_citations(
        "Speedup is bounded by serial fraction [EV-1], see also [EV-99].",
        retrieved,
        allowed_document_ids={doc_id},
        allowed_version_ids={ver_id},
    )
    assert "[EV-1]" in cleaned
    assert "[EV-99]" not in cleaned
    assert rejected == ["[EV-99]"]
    assert len(cits) == 1
    assert cits[0].evidence_id == ev_id
    assert cits[0].page_number == 2

    # Case 2: Only fabricated [EV-42] -> must NOT silently substitute EV-1
    cleaned2, cits2, rejected2 = validate_and_bind_citations(
        "Unverified statement [EV-42].",
        retrieved,
        allowed_document_ids={doc_id},
        allowed_version_ids={ver_id},
    )
    assert "[EV-42]" not in cleaned2
    assert rejected2 == ["[EV-42]"]
    assert cits2 == []


@pytest.mark.asyncio
async def test_evidence_first_rag_end_to_end_relevance_versioning_and_idor(
    async_client: AsyncClient,
    rag_users,
    monkeypatch,
):
    user_a, user_b = rag_users
    headers_a = {"X-User-Id": str(user_a.id)}
    headers_b = {"X-User-Id": str(user_b.id)}

    async def fake_generate(prompt, **kwargs):
        if "94%" in prompt:
            return AIResponse(
                text="The updated Beta v2 metric reports 94% accuracy [EV-1].",
                provider="mock",
                model="mock-rag",
            )
        return AIResponse(
            text="The consensus protocol uses Raft leader election [EV-1]. Ignored phantom ref [EV-88].",
            provider="mock",
            model="mock-rag",
        )

    monkeypatch.setattr(ai_cascade, "generate", fake_generate)

    # Create Subject for User A
    sub_res = await async_client.post(
        "/api/v1/subjects",
        json={"name": "Distributed Systems"},
        headers=headers_a,
    )
    assert sub_res.status_code == 201
    subject_id = sub_res.json()["id"]

    # Upload 2-page PDF: Page 1 about Raft, Page 2 about Byzantine Fault Tolerance
    pdf_bytes = _pdf_with_pages([
        "Raft Consensus Protocol: Leader election guarantees safety through randomized election timeouts and term numbers.",
        "Byzantine Fault Tolerance (PBFT) tolerates arbitrary malicious nodes using three-phase commit.",
    ])
    up_res = await async_client.post(
        f"/api/v1/documents/{subject_id}/upload?async_mode=false",
        files={"file": ("consensus_notes.pdf", io.BytesIO(pdf_bytes), "application/pdf")},
        headers=headers_a,
    )
    assert up_res.status_code == 201
    doc_data = up_res.json()
    doc_id = doc_data["id"]
    ver1_id = doc_data["versions"][0]["id"]

    # 1. Relevant query returns grounded answer, real DB evidence citation, strips [EV-88]
    q_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "How does Raft leader election work?", "subject_id": subject_id},
        headers=headers_a,
    )
    assert q_res.status_code == 200
    q_data = q_res.json()
    assert q_data["insufficient_evidence"] is False
    assert "[EV-88]" not in q_data["answer"]
    assert "[EV-88]" in q_data["rejected_citations"]
    assert len(q_data["citations"]) >= 1

    first_cit = q_data["citations"][0]
    assert first_cit["filename"] == "consensus_notes.pdf"
    assert first_cit["page_number"] == 1
    assert first_cit["document_version_id"] == ver1_id

    # Verify citation excerpt matches actual stored PostgreSQL DocumentEvidence
    async with async_session_factory() as session:
        stored_ev = await session.get(DocumentEvidence, uuid.UUID(first_cit["evidence_id"]))
        assert stored_ev is not None
        assert first_cit["excerpt"].rstrip(".") in stored_ev.content

    # 2. Completely unrelated query triggers transparent insufficient-evidence fallback
    unrel_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "What is the recipe for chocolate soufflé baking temperature?", "subject_id": subject_id},
        headers=headers_a,
    )
    assert unrel_res.status_code == 200
    unrel_data = unrel_res.json()
    assert unrel_data["insufficient_evidence"] is True
    assert unrel_data["answer"] == INSUFFICIENT_EVIDENCE_MESSAGE
    assert unrel_data["citations"] == []

    # 3. Cross-user query rejected with 404
    cross_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "How does Raft work?", "subject_id": subject_id},
        headers=headers_b,
    )
    assert cross_res.status_code == 404

    # 4. Version provenance: upload global research paper v1 -> v2 and verify citations point to v2
    r1 = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("versioned_paper.pdf", io.BytesIO(_pdf_with_pages(["Alpha version metric: 71% accuracy."])), "application/pdf")},
        headers=headers_a,
    )
    p_id = r1.json()["id"]
    r2 = await async_client.post(
        f"/api/v1/research/papers/{p_id}/versions?async_mode=false",
        files={"file": ("versioned_paper_v2.pdf", io.BytesIO(_pdf_with_pages(["Beta v2 updated metric: 94% accuracy."])), "application/pdf")},
        headers=headers_a,
    )
    assert r2.status_code == 201
    v2_id = r2.json()["versions"][0]["id"] if r2.json()["versions"][0]["version_number"] == 2 else r2.json()["versions"][1]["id"]

    vq_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "What is the updated accuracy metric?", "document_id": p_id},
        headers=headers_a,
    )
    assert vq_res.status_code == 200
    vq_cits = vq_res.json()["citations"]
    assert len(vq_cits) >= 1
    assert vq_cits[0]["document_version_id"] == v2_id
    assert "94%" in vq_cits[0]["excerpt"]


@pytest.mark.asyncio
async def test_claim_to_evidence_validation_rejects_unsupported_claim():
    doc_id = uuid.uuid4()
    ver_id = uuid.uuid4()
    retrieved = [
        RetrievedEvidence(
            evidence_id=uuid.uuid4(),
            document_id=doc_id,
            document_version_id=ver_id,
            document_filename="syllabus.pdf",
            chunk_index=0,
            page_number=1,
            slide_number=None,
            element_id="p1_1",
            element_type="text_block",
            source_origin="native",
            content="Module 1 covers Intelligent Agents, Rationality, and Uninformed Search strategies.",
            bounding_box=None,
            score=0.88,
            lexical_score=0.9,
            semantic_score=0.8,
        ),
        RetrievedEvidence(
            evidence_id=uuid.uuid4(),
            document_id=uuid.uuid4(),
            document_version_id=uuid.uuid4(),
            document_filename="AI_ASSIGNMENT_1.docx",
            chunk_index=0,
            page_number=1,
            slide_number=None,
            element_id="a1_1",
            element_type="text_block",
            source_origin="native",
            content="Implement Breadth-First Search and Depth-First Search in Python using adjacency lists.",
            bounding_box=None,
            score=0.51,
            lexical_score=0.4,
            semantic_score=0.5,
        ),
    ]

    raw = (
        "Module 1 covers Intelligent Agents and Uninformed Search strategies [EV-1]. "
        "Quantum entanglement teleportation drives faster-than-light spacecraft propulsion [EV-2]."
    )
    cleaned, cits, rejected = validate_and_bind_citations(raw, retrieved)
    assert "[EV-1]" in cleaned
    assert "[EV-2]" not in cleaned
    assert "[EV-2]" in rejected
    assert len(cits) == 1
    assert cits[0].filename == "syllabus.pdf"


@pytest.mark.asyncio
async def test_syllabus_scope_isolation_excludes_assignments_and_handles_missing_syllabus(
    async_client: AsyncClient,
    rag_users,
    monkeypatch,
):
    user_a, _ = rag_users
    headers_a = {"X-User-Id": str(user_a.id)}

    async def fake_generate(prompt, **kwargs):
        user_q = prompt.split("USER QUESTION:\n", 1)[-1]
        if "Backtracking" in user_q or "VALIDATION ERRORS" in prompt:
            # First return malformed disconnected diagram, then valid on repair retry
            if "VALIDATION ERRORS" in prompt:
                return AIResponse(
                    text=(
                        "Graph coloring backtracking assigns safe colors [EV-1].\n\n"
                        "```mermaid\nflowchart TD\n"
                        "A[\"Start\"] --> B{\"All Colored?\"}\n"
                        "B -->|Yes| C[\"Return Solution\"]\n"
                        "B -->|No| D[\"Try Color\"]\n"
                        "D --> E{\"Safe?\"}\n"
                        "E -->|Yes| B\n"
                        "E -->|No| D\n"
                        "```"
                    ),
                    provider="mock",
                    model="mock-rag",
                )
            return AIResponse(
                text=(
                    "Graph coloring backtracking assigns safe colors [EV-1].\n\n"
                    "```mermaid\nflowchart TD\nA[\"Start\"] --> B[\"End\"]\nOrphan[\"Unused\"]\n```"
                ),
                provider="mock",
                model="mock-rag",
            )
        if "Assignment 3" in user_q:
            return AIResponse(
                text="Assignment 3 describes the lab submission rubric [EV-1].",
                provider="mock",
                model="mock-rag",
            )
        if "syllabus" in user_q.lower():
            return AIResponse(
                text=(
                    "## Artificial Intelligence Syllabus\n\n"
                    "### Module 1: Intelligent Agents\n- Intelligent Agents and State Space Search [EV-1]\n\n"
                    "### Module 2: Constraint Satisfaction & Backtracking\n- Graph Coloring and Arc Consistency [EV-2]"
                ),
                provider="mock",
                model="mock-rag",
            )
        return AIResponse(
            text="Module 1 covers Intelligent Agents [EV-1].",
            provider="mock",
            model="mock-rag",
        )

    monkeypatch.setattr(ai_cascade, "generate", fake_generate)

    # Subject 1: Only assignments, NO syllabus
    s_only_assign = await async_client.post(
        "/api/v1/subjects",
        json={"name": "AI Assignments Only"},
        headers=headers_a,
    )
    assert s_only_assign.status_code == 201
    sub_no_syl_id = s_only_assign.json()["id"]

    await async_client.post(
        f"/api/v1/documents/{sub_no_syl_id}/upload?async_mode=false",
        files={"file": ("AI_ASSIGNMENT_1.pdf", io.BytesIO(_pdf_with_pages(["Assignment 1: Implement BFS and DFS."])), "application/pdf")},
        headers=headers_a,
    )
    await async_client.post(
        f"/api/v1/documents/{sub_no_syl_id}/upload?async_mode=false",
        files={"file": ("AI_ASSIGNMENT_2.pdf", io.BytesIO(_pdf_with_pages(["Assignment 2: Solve 8-puzzle with A*."])), "application/pdf")},
        headers=headers_a,
    )

    missing_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "Tell me the syllabus in detail", "subject_id": sub_no_syl_id},
        headers=headers_a,
    )
    assert missing_res.status_code == 200
    mdata = missing_res.json()
    assert mdata["insufficient_evidence"] is True
    assert mdata["citations"] == []
    assert "No syllabus document" in mdata["answer"]

    # Subject 2: Syllabus + Assignments -> syllabus query MUST exclude assignments
    s_with_syl = await async_client.post(
        "/api/v1/subjects",
        json={"name": "Artificial Intelligence Complete"},
        headers=headers_a,
    )
    assert s_with_syl.status_code == 201
    sub_syl_id = s_with_syl.json()["id"]

    syl_pdf = _pdf_with_pages([
        "CS401 Course Syllabus & Course Objectives\nModule 1: Intelligent Agents and State Space Search.",
        "Module 2: Constraint Satisfaction & Backtracking\nTopics: Graph Coloring, Forward Checking, Arc Consistency.",
    ])
    await async_client.post(
        f"/api/v1/documents/{sub_syl_id}/upload?async_mode=false",
        files={"file": ("syllabus.pdf", io.BytesIO(syl_pdf), "application/pdf")},
        headers=headers_a,
    )
    for idx in (1, 2, 3):
        await async_client.post(
            f"/api/v1/documents/{sub_syl_id}/upload?async_mode=false",
            files={"file": (f"AI_ASSIGNMENT_{idx}.pdf", io.BytesIO(_pdf_with_pages([f"Assignment {idx} problem statement and lab submission rubric."])), "application/pdf")},
            headers=headers_a,
        )

    syl_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "Tell me the syllabus in detail", "subject_id": sub_syl_id},
        headers=headers_a,
    )
    assert syl_res.status_code == 200
    sdata = syl_res.json()
    assert sdata["insufficient_evidence"] is False
    assert len(sdata["citations"]) >= 2
    cited_files = {c["filename"] for c in sdata["citations"]}
    assert cited_files == {"syllabus.pdf"}
    assert "Module 2" in sdata["answer"]

    # Explicit Assignment 3 query isolates AI_ASSIGNMENT_3.pdf
    assign_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "Explain Assignment 3 submission rubric", "subject_id": sub_syl_id},
        headers=headers_a,
    )
    assert assign_res.status_code == 200
    assert {c["filename"] for c in assign_res.json()["citations"]} == {"AI_ASSIGNMENT_3.pdf"}

    # Flowchart generation triggers validation + automatic repair retry on disconnected graph
    flow_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "Explain Graph Coloring Backtracking with a flowchart", "subject_id": sub_syl_id},
        headers=headers_a,
    )
    assert flow_res.status_code == 200
    fdata = flow_res.json()
    assert "Orphan" not in fdata["answer"]
    assert "All Colored?" in fdata["answer"]


@pytest.mark.asyncio
async def test_qa_fallback_strips_ocr_boilerplate_and_truncates_on_word_boundaries(
    async_client: AsyncClient,
    rag_users,
    monkeypatch,
):
    from app.services.rag import clean_qa_snippet, truncate_at_boundary

    raw_noisy = (
        "Embedded Visual #1 in speech_paper.pdf: The synthesizer decouples pitch and timbre, "
        "allowing flexible vocal articulation across multiple speakers while maintaining low latency "
        "and natural prosody across long-form utterances without any abrupt spectral discontinuity in practice."
    )
    cleaned = clean_qa_snippet(raw_noisy)
    assert "Embedded Visual #1" not in cleaned
    truncated = truncate_at_boundary(cleaned, 120)
    assert truncated.endswith((".", "…"))
    # Ensure it did not cut mid-word (last token before ellipsis must be a complete word)
    last_word = truncated.rstrip("….").split()[-1]
    assert last_word in cleaned.split()

    # End-to-end RAG query when ai_cascade fails returns word-boundary clean fallback
    user_a, _ = rag_users
    headers_a = {"X-User-Id": str(user_a.id)}
    sub_res = await async_client.post(
        "/api/v1/subjects",
        json={"name": "Speech Synthesis"},
        headers=headers_a,
    )
    assert sub_res.status_code == 201
    subject_id = sub_res.json()["id"]

    long_pdf = _pdf_with_pages([
        "Embedded Visual #1 in speech.pdf: Neural speech synthesis decouples pitch and timbre, "
        "allowing flexible vocal articulation across diverse speaker identities while preserving prosody, "
        "intelligibility, and spectral continuity over extended multi-sentence acoustic synthesis benchmarks "
        "under constrained CPU inference budgets."
    ])
    up_res = await async_client.post(
        f"/api/v1/documents/{subject_id}/upload?async_mode=false",
        files={"file": ("speech.pdf", io.BytesIO(long_pdf), "application/pdf")},
        headers=headers_a,
    )
    assert up_res.status_code == 201

    async def boom(*args, **kwargs):
        raise RuntimeError("Simulated provider outage")

    monkeypatch.setattr(ai_cascade, "generate", boom)

    q_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "How does neural speech synthesis work?", "subject_id": subject_id},
        headers=headers_a,
    )
    assert q_res.status_code == 200
    q_data = q_res.json()
    assert q_data["provider"] == "evidence_fallback"
    assert "Embedded Visual #1" not in q_data["answer"]
    assert "[EV-1]" not in q_data["answer"]
    assert "Page 1" in q_data["answer"]
    assert len(q_data["citations"]) >= 1


