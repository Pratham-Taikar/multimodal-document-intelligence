"""Integration tests for Global Research Studio (subject-independent papers, versioning, persistence, IDOR)."""

import io
import uuid
import pytest
import pymupdf
from httpx import AsyncClient

from app.db.session import async_session_factory
from app.models.entities import Document, User
from app.services.ai_cascade import AIResponse, ai_cascade


def _build_pdf_bytes(text: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text, fontsize=12)
    buf = doc.tobytes()
    doc.close()
    return buf


@pytest.fixture
async def two_users():
    u1 = User(id=uuid.uuid4(), email=f"res_a_{uuid.uuid4().hex[:6]}@test.local", name="Researcher A")
    u2 = User(id=uuid.uuid4(), email=f"res_b_{uuid.uuid4().hex[:6]}@test.local", name="Researcher B")
    async with async_session_factory() as session:
        session.add_all([u1, u2])
        await session.commit()
        await session.refresh(u1)
        await session.refresh(u2)
    return u1, u2


@pytest.mark.asyncio
async def test_global_research_studio_lifecycle_and_idor(
    async_client: AsyncClient,
    two_users,
    monkeypatch,
):
    user_a, user_b = two_users
    headers_a = {"X-User-Id": str(user_a.id)}
    headers_b = {"X-User-Id": str(user_b.id)}

    call_counter = {"count": 0}

    async def fake_generate(prompt, **kwargs):
        call_counter["count"] += 1
        return AIResponse(
            text=f"Grounded Paper Analysis #{call_counter['count']} based on [EV-1].",
            provider="mock_provider",
            model="mock-model-1",
        )

    monkeypatch.setattr(ai_cascade, "generate", fake_generate)

    # 1. Upload research paper WITHOUT any subject
    pdf_v1 = _build_pdf_bytes(
        "Attention Is All You Need. The Transformer architecture relies entirely on self-attention [1]."
    )
    up_res = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("transformer_v1.pdf", io.BytesIO(pdf_v1), "application/pdf")},
        data={"display_name": "Transformer Paper"},
        headers=headers_a,
    )
    assert up_res.status_code == 201
    doc = up_res.json()
    paper_id = doc["id"]
    assert doc["subject_id"] is None
    assert doc["document_scope"] == "research"
    assert doc["processing_status"] == "completed"
    assert doc["active_version_number"] == 1

    # 2. User A can list and reopen their own paper; User B cannot see or access it
    list_a = await async_client.get("/api/v1/research/papers", headers=headers_a)
    assert list_a.status_code == 200
    assert any(item["document"]["id"] == paper_id for item in list_a.json())

    list_b = await async_client.get("/api/v1/research/papers", headers=headers_b)
    assert list_b.status_code == 200
    assert not any(item["document"]["id"] == paper_id for item in list_b.json())

    get_b = await async_client.get(f"/api/v1/research/papers/{paper_id}", headers=headers_b)
    assert get_b.status_code == 404

    del_b = await async_client.delete(f"/api/v1/research/papers/{paper_id}", headers=headers_b)
    assert del_b.status_code == 404

    # 3. Generate breakdown analysis -> persisted & cached on reopen
    an_1 = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/analyses",
        json={"analysis_mode": "breakdown", "force_regenerate": False},
        headers=headers_a,
    )
    assert an_1.status_code == 200
    a1_data = an_1.json()
    assert a1_data["status"] == "completed"
    assert a1_data["revision_number"] == 1
    assert a1_data["was_cached"] is False
    assert len(a1_data["citations"]) >= 1
    assert call_counter["count"] == 1

    # Reopening returns persisted record WITHOUT calling AI again
    an_reopen = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/analyses",
        json={"analysis_mode": "breakdown", "force_regenerate": False},
        headers=headers_a,
    )
    assert an_reopen.status_code == 200
    assert an_reopen.json()["id"] == a1_data["id"]
    assert an_reopen.json()["was_cached"] is True
    assert call_counter["count"] == 1

    # 4. Regenerate creates revision 2 while preserving revision 1
    an_regen = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/analyses",
        json={"analysis_mode": "breakdown", "force_regenerate": True},
        headers=headers_a,
    )
    assert an_regen.status_code == 200
    a2_data = an_regen.json()
    assert a2_data["revision_number"] == 2
    assert a2_data["id"] != a1_data["id"]
    assert a2_data["was_cached"] is False
    assert call_counter["count"] == 2

    hist_res = await async_client.get(
        f"/api/v1/research/papers/{paper_id}/analyses", headers=headers_a
    )
    assert hist_res.status_code == 200
    assert len(hist_res.json()) == 2

    # 5. Upload a new version (v2) without losing historical v1 analyses
    pdf_v2 = _build_pdf_bytes(
        "Revised Transformer Paper v2: Multi-head attention projects queries, keys, and values."
    )
    ver_res = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/versions?async_mode=false",
        files={"file": ("transformer_v2.pdf", io.BytesIO(pdf_v2), "application/pdf")},
        headers=headers_a,
    )
    assert ver_res.status_code == 201
    v2_doc = ver_res.json()
    assert v2_doc["active_version_number"] == 2
    assert len(v2_doc["versions"]) == 2

    # Historical v1 analysis is still intact and reopenable
    reopen_old = await async_client.get(
        f"/api/v1/research/analyses/{a1_data['id']}", headers=headers_a
    )
    assert reopen_old.status_code == 200
    assert reopen_old.json()["id"] == a1_data["id"]

    # 6. Failed processing can be retried safely
    async with async_session_factory() as session:
        db_doc = await session.get(Document, uuid.UUID(paper_id))
        db_doc.processing_status = "failed"
        db_doc.processing_error = "Simulated transient parser failure"
        await session.commit()

    retry_res = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/retry?async_mode=false",
        headers=headers_a,
    )
    assert retry_res.status_code == 200
    assert retry_res.json()["processing_status"] == "completed"
    assert retry_res.json()["processing_error"] is None

    # 7. Delete paper soft-deletes it cleanly
    del_a = await async_client.delete(f"/api/v1/research/papers/{paper_id}", headers=headers_a)
    assert del_a.status_code == 204
    after_del = await async_client.get(f"/api/v1/research/papers/{paper_id}", headers=headers_a)
    assert after_del.status_code == 404


@pytest.mark.asyncio
async def test_auth_sync_resilience_and_invalid_upload_error_handling(
    async_client: AsyncClient,
):
    # Duplicate email rows must NOT trigger MultipleResultsFound 500 on /api/v1/auth/sync
    uid_suffix = uuid.uuid4().hex[:8]
    dup_email = f"dup_{uid_suffix}@test.local"
    mongo_1 = f"mongo_dup_1_{uid_suffix}"
    mongo_other = f"mongo_dup_other_{uid_suffix}"
    async with async_session_factory() as session:
        session.add(User(id=uuid.uuid4(), email=dup_email, name="User One", mongo_id=mongo_1))
        await session.commit()

    res1 = await async_client.post(
        "/api/v1/auth/sync",
        json={"mongo_user_id": mongo_1, "email": dup_email, "name": "User One"},
    )
    assert res1.status_code == 200
    user_id = res1.json()["user_id"]

    # Syncing again with same email and a different mongo_user_id resolves deterministically
    res2 = await async_client.post(
        "/api/v1/auth/sync",
        json={"mongo_user_id": mongo_other, "email": dup_email, "name": "User Updated"},
    )
    assert res2.status_code == 200

    # Unsupported extension returns clean 400 (not 500)
    bad_ext = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("malware.exe", io.BytesIO(b"MZ..."), "application/octet-stream")},
        headers={"X-User-Id": user_id},
    )
    assert bad_ext.status_code == 400

    # Corrupted PDF with bad signature returns 400; malformed PDF body after %PDF- persists failed status cleanly in sync mode
    bad_sig_pdf = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("not_a_pdf.pdf", io.BytesIO(b"not a valid pdf header"), "application/pdf")},
        headers={"X-User-Id": user_id},
    )
    assert bad_sig_pdf.status_code == 400

    bad_body_pdf = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("corrupt_body.pdf", io.BytesIO(b"%PDF-1.4\n%%corrupted-stream-data"), "application/pdf")},
        headers={"X-User-Id": user_id},
    )
    assert bad_body_pdf.status_code == 201
    assert bad_body_pdf.json()["processing_status"] == "failed"
    assert bad_body_pdf.json()["processing_error"]


def test_clean_extracted_text_normalizes_artifacts_and_hyphenation():
    from app.services.research import clean_extracted_text

    raw_sample = """
    **** Abstract ****
    Recent advance- 
    ments in multi- modal document intelligence have demon-
    strated high accu- racy.
    ================
    [OCR_PAGE_1]
    Key results:
    - Precision: 94.2%
    - Recall: 91.8%
    """
    cleaned = clean_extracted_text(raw_sample)
    assert "****" not in cleaned
    assert "====" not in cleaned
    assert "[OCR_PAGE_1]" not in cleaned
    assert "advancements" in cleaned
    assert "multimodal" in cleaned
    assert "demonstrated" in cleaned
    assert "accuracy" in cleaned
    assert "- Precision: 94.2%" in cleaned


def test_format_evidence_preserving_fallback_breakdown_sections():
    from app.services.research import format_evidence_preserving_fallback
    from app.models.entities import Document, DocumentEvidence, DocumentVersion

    doc = Document(
        id=uuid.uuid4(),
        display_name="Attention Is All You Need",
        original_filename="attention.pdf",
    )
    ver = DocumentVersion(
        id=uuid.uuid4(),
        document_id=doc.id,
        version_number=1,
    )
    evs = [
        DocumentEvidence(
            id=uuid.uuid4(),
            document_version_id=ver.id,
            chunk_index=0,
            page_number=1,
            source_origin="native",
            content="Abstract: The dominant sequence transduction models are based on recurrent neural networks.",
        ),
        DocumentEvidence(
            id=uuid.uuid4(),
            document_version_id=ver.id,
            chunk_index=1,
            page_number=2,
            source_origin="native",
            content="1. Introduction: Recurrent models typically factor computation along the symbol positions.",
        ),
        DocumentEvidence(
            id=uuid.uuid4(),
            document_version_id=ver.id,
            chunk_index=2,
            page_number=3,
            source_origin="native",
            content="2. Model Architecture: The Transformer follows this overall architecture using stacked self-attention.",
        ),
    ]

    fallback = format_evidence_preserving_fallback(doc, ver, evs, "breakdown")
    assert "AI synthesis is temporarily unavailable" in fallback
    assert "[!NOTE]" not in fallback
    assert "### 1. Paper Overview & Metadata" in fallback
    assert "### 2. Research Problem & Motivation" in fallback
    assert "### 3. Objectives & Scope" in fallback
    assert "### 4. Proposed Solution" in fallback
    assert "### 5. Main Techniques & Models" in fallback
    assert "### 6. Key Results & Important Contributions" in fallback
    assert "### 7. Key Conclusions & Practical Takeaways" in fallback
    assert "[EV-1]" in fallback


def test_format_evidence_preserving_fallback_all_modes():
    from app.services.research import format_evidence_preserving_fallback
    from app.models.entities import Document, DocumentEvidence, DocumentVersion

    doc = Document(
        id=uuid.uuid4(),
        display_name="Attention Is All You Need",
        original_filename="attention.pdf",
    )
    ver = DocumentVersion(
        id=uuid.uuid4(),
        document_id=doc.id,
        version_number=1,
    )
    evs = [
        DocumentEvidence(
            id=uuid.uuid4(),
            document_version_id=ver.id,
            chunk_index=0,
            page_number=1,
            source_origin="native",
            content="Abstract: Attention mechanisms have become an integral part of sequence modeling.",
        )
    ]

    # Methodology
    m_fb = format_evidence_preserving_fallback(doc, ver, evs, "methodology")
    assert "### 1. Research Approach & Experimental Design" in m_fb
    assert "### 2. Dataset & Data Sources" in m_fb
    assert "### 6. System Architecture & Workflow Pipeline" in m_fb
    assert "### 9. Architecture Pipeline Diagram" in m_fb

    # Critique
    c_fb = format_evidence_preserving_fallback(doc, ver, evs, "critique")
    assert "### 1. Strengths" in c_fb
    assert "Author-Acknowledged Limitations" in c_fb
    assert "Potential Methodological Weaknesses" in c_fb
    assert "### 3. Critical Evaluation" in c_fb
    assert "### 5. Reviewer Recommendation & Rationale" in c_fb

    # Citations
    cit_fb = format_evidence_preserving_fallback(doc, ver, evs, "citations")
    assert "### 1. Formatted Academic Citations" in cit_fb
    assert "IEEE Style (Default)" in cit_fb
    assert "```bibtex" in cit_fb
    assert "@misc{" in cit_fb
    assert "### 3. Metadata Verification & Completeness" in cit_fb


def test_select_feature_evidence_and_normalization():
    from app.services.research import select_feature_evidence, validate_and_normalize_research_output
    from app.models.entities import Document, DocumentEvidence

    doc = Document(
        id=uuid.uuid4(),
        display_name="BERT: Pre-training of Deep Bidirectional Transformers",
        original_filename="bert.pdf",
    )

    # 25 mock evidences with varying content
    evs = []
    for i in range(25):
        kw = "architecture algorithm pipeline training loss" if i in [5, 12, 18] else "text passage"
        evs.append(
            DocumentEvidence(
                id=uuid.uuid4(),
                document_version_id=uuid.uuid4(),
                chunk_index=i,
                page_number=(i // 2) + 1,
                source_origin="native",
                content=f"Chunk {i} content: {kw} details here.",
            )
        )

    # Methodology evidence selection prioritizes chunks with method keywords
    method_evs = select_feature_evidence(evs, "methodology")
    method_indices = [e.chunk_index for e in method_evs]
    assert 5 in method_indices
    assert 12 in method_indices
    assert 18 in method_indices

    # Normalization tests
    raw_citations = "### 1. Formatted Academic Citations\nSome text"
    normalized_cit = validate_and_normalize_research_output(raw_citations, "citations", doc)
    assert "```bibtex" in normalized_cit
    assert "@misc{" in normalized_cit

    # Mermaid sanitization in normalization
    raw_mermaid = "```mermaid\nflowchart TD\nA[Start] - --> B[End]\n```"
    normalized_mermaid = validate_and_normalize_research_output(raw_mermaid, "methodology", doc)
    assert "- -->" not in normalized_mermaid
    assert "-->" in normalized_mermaid


@pytest.mark.asyncio
async def test_all_four_modes_and_ai_cascade_failure_on_real_pdf(
    async_client: AsyncClient,
    monkeypatch,
):
    """End-to-end validation of all 4 Research Studio modes + AICascadeService failure fallback on a real PDF."""
    import httpx
    from app.services.diagrams import extract_mermaid_blocks, validate_mermaid_diagram

    # Create user
    uid_suffix = uuid.uuid4().hex[:8]
    sync_res = await async_client.post(
        "/api/v1/auth/sync",
        json={
            "mongo_user_id": f"mongo_4mode_{uid_suffix}",
            "email": f"four_mode_{uid_suffix}@test.local",
            "name": "Four Mode Validator",
        },
    )
    assert sync_res.status_code == 200
    headers = {"X-User-Id": sync_res.json()["user_id"]}

    # Build a realistic 2-page research PDF (intentionally omitting DOI, venue, volume, pages, and publication year)
    pdf_doc = pymupdf.open()
    p1 = pdf_doc.new_page()
    p1.insert_text(
        (72, 72),
        (
            "Adaptive Retrieval-Augmented Document Synthesis\n"
            "Authors: Jane Doe, John Smith\n"
            "**** Abstract ****\n"
            "We propose HybridRAG, a multi-\nmodal retrieval framework combining dense vector search and BM25 [OCR_PAGE_1].\n"
            "1. Introduction & Problem\n"
            "Single-pass retrieval struggles with visual diagrams and noisy scanned PDFs.\n"
        ),
        fontsize=11,
    )
    p2 = pdf_doc.new_page()
    p2.insert_text(
        (72, 72),
        (
            "2. Methodology & Architecture\n"
            "Pipeline: Document Parser -> Chunk Indexer -> Hybrid Retriever -> Citation Binder.\n"
            "Dataset: Evaluated on 500 internal academic notes. Learning rate and GPU hardware are omitted.\n"
            "3. Results & Author-Acknowledged Limitations\n"
            "HybridRAG achieved 91.4% citation precision.\n"
            "Limitations: The authors acknowledge higher latency on scanned OCR pages and single-language evaluation.\n"
        ),
        fontsize=11,
    )
    pdf_bytes = pdf_doc.tobytes()
    pdf_doc.close()

    up_res = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("hybridrag_paper.pdf", io.BytesIO(pdf_bytes), "application/pdf")},
        data={"display_name": "Adaptive Retrieval-Augmented Document Synthesis"},
        headers=headers,
    )
    assert up_res.status_code == 201
    paper_id = up_res.json()["id"]
    assert up_res.json()["processing_status"] == "completed"

    # Original document download works for owner and returns exact PDF bytes + filename
    dl_res = await async_client.get(
        f"/api/v1/documents/{paper_id}/download",
        headers=headers,
    )
    assert dl_res.status_code == 200
    assert dl_res.headers["content-type"].startswith("application/pdf")
    assert 'filename="hybridrag_paper.pdf"' in dl_res.headers["content-disposition"]
    assert dl_res.content.startswith(b"%PDF")

    # Different user cannot download another user's research paper
    other_sync = await async_client.post(
        "/api/v1/auth/sync",
        json={
            "mongo_user_id": f"mongo_other_{uid_suffix}",
            "email": f"other_{uid_suffix}@test.local",
            "name": "Other User",
        },
    )
    assert other_sync.status_code == 200
    other_dl = await async_client.get(
        f"/api/v1/documents/{paper_id}/download",
        headers={"X-User-Id": other_sync.json()["user_id"]},
    )
    assert other_dl.status_code == 404

    # Part A: Grounded LLM responses across all 4 modes
    async def grounded_generate(prompt, **kwargs):
        if "TASK (BREAKDOWN):" in prompt:
            return AIResponse(
                text=(
                    "### 1. Paper Overview & Metadata\n"
                    "- Title: Adaptive Retrieval-Augmented Document Synthesis; Authors: Jane Doe, John Smith; Venue/Year: Not stated in the paper [EV-1].\n\n"
                    "### 2. Research Problem & Motivation\n"
                    "- Single-pass retrieval struggles with visual diagrams and scanned PDFs [EV-1].\n\n"
                    "### 3. Objectives & Scope\n"
                    "- Combine dense vector search with BM25 lexical matching [EV-1].\n\n"
                    "### 4. Proposed Solution\n"
                    "- HybridRAG pipeline [EV-1].\n\n"
                    "### 5. Main Techniques & Models\n"
                    "- Dense vector search + BM25 + citation binding [EV-1].\n\n"
                    "### 6. Key Results & Important Contributions\n"
                    "- Achieved 91.4% citation precision on 500 academic notes [EV-2].\n\n"
                    "### 7. Key Conclusions & Practical Takeaways\n"
                    "- Improves grounded citation precision over single-pass retrieval [EV-2]."
                ),
                provider="mock_llm",
                model="mock-gemini",
            )
        if "TASK (METHODOLOGY):" in prompt:
            return AIResponse(
                text=(
                    "### 1. Research Approach & Experimental Design\n- Empirical pipeline evaluation [EV-2].\n\n"
                    "### 2. Dataset & Data Sources\n- 500 internal academic notes [EV-2].\n\n"
                    "### 3. Data Preprocessing & Preparation\n- Document parsing and chunk indexing [EV-2].\n\n"
                    "### 4. Feature Engineering & Selection\n- Dense embeddings and BM25 lexical tokens [EV-1].\n\n"
                    "### 5. Algorithms, Models & Theoretical Formulations\n- Hybrid vector + BM25 retrieval [EV-1].\n\n"
                    "### 6. System Architecture & Workflow Pipeline\n- 1. Parse -> 2. Index -> 3. Retrieve -> 4. Bind Citations [EV-2].\n\n"
                    "### 7. Training & Implementation Procedure\n- Learning rate and GPU hardware: Not stated in the paper.\n\n"
                    "### 8. Evaluation Methodology\n- Citation precision metric [EV-2].\n\n"
                    "### 9. Architecture Pipeline Diagram\n"
                    "```mermaid\nflowchart TD\n"
                    '  Parser["Document Parser"] --> Indexer["Chunk Indexer"]\n'
                    '  Indexer --> Retriever["Hybrid Retriever"]\n'
                    '  Retriever --> Binder["Citation Binder"]\n'
                    "```"
                ),
                provider="mock_llm",
                model="mock-gemini",
            )
        if "TASK (CRITIQUE):" in prompt:
            return AIResponse(
                text=(
                    "### 1. Strengths\n- **Novelty & Contribution:** Combines dense and BM25 retrieval [EV-1].\n\n"
                    "### 2. Limitations\n"
                    "- **Author-Acknowledged Limitations:** Higher latency on scanned OCR pages and single-language evaluation [EV-2].\n"
                    "- **Potential Methodological Weaknesses:** Internal dataset is not publicly benchmarked [EV-2].\n\n"
                    "### 3. Critical Evaluation\n- **Evidence Assessment:** Supports precision claim on internal notes [EV-2].\n\n"
                    "### 4. Suggestions for Improvement\n- **Recommended Additional Experiments:** Cross-lingual benchmarks.\n\n"
                    "### 5. Reviewer Recommendation & Rationale\n- **Recommendation:** Weak Accept."
                ),
                provider="mock_llm",
                model="mock-gemini",
            )
        return AIResponse(
            text=(
                "### 1. Formatted Academic Citations\n"
                '- **IEEE Style (Default):** J. Doe and J. Smith, "Adaptive Retrieval-Augmented Document Synthesis."\n'
                "- **APA 7th Edition:** Doe, J., & Smith, J. (n.d.). Adaptive Retrieval-Augmented Document Synthesis.\n"
                '- **MLA 9th Edition:** Doe, Jane, and John Smith. "Adaptive Retrieval-Augmented Document Synthesis."\n\n'
                "### 2. BibTeX Entry\n"
                "```bibtex\n@misc{Doe_AdaptiveRetrieval,\n"
                '  title = "Adaptive Retrieval-Augmented Document Synthesis",\n'
                '  author = "Jane Doe and John Smith"\n'
                "}\n```\n\n"
                "### 3. Metadata Verification & Completeness\n"
                "- **Verified Fields Present in Evidence:** Title, Authors.\n"
                "- **Missing / Unverified Fields:** Warning: The following fields are not stated in the paper evidence and have not been fabricated: Publication Year, Venue, Volume, Pages, DOI.\n"
                "- **Publication Status:** Unpublished manuscript / technical report."
            ),
            provider="mock_llm",
            model="mock-gemini",
        )

    monkeypatch.setattr(ai_cascade, "generate", grounded_generate)

    mode_outputs = {}
    for mode in ("breakdown", "methodology", "critique", "citations"):
        res = await async_client.post(
            f"/api/v1/research/papers/{paper_id}/analyses",
            json={"analysis_mode": mode, "force_regenerate": False},
            headers=headers,
        )
        assert res.status_code == 200
        data = res.json()
        assert data["status"] == "completed"
        assert data["model_provider"] == "mock_llm"
        mode_outputs[mode] = data["content"]

    assert len(set(mode_outputs.values())) == 4
    assert "### 1. Paper Overview & Metadata" in mode_outputs["breakdown"]
    assert "Not stated in the paper" in mode_outputs["methodology"]
    m_blocks = extract_mermaid_blocks(mode_outputs["methodology"])
    assert len(m_blocks) == 1
    assert validate_mermaid_diagram(m_blocks[0][2]).valid is True
    assert "Author-Acknowledged Limitations" in mode_outputs["critique"]
    assert "Potential Methodological Weaknesses" in mode_outputs["critique"]
    assert "```bibtex" in mode_outputs["citations"]
    assert "have not been fabricated" in mode_outputs["citations"]
    assert "10.1145" not in mode_outputs["citations"]

    # Part B: Simulate genuine LLM provider failure inside ai_cascade.py (all provider calls fail)
    monkeypatch.undo()
    from app.core.config import settings
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "fake-key")
    monkeypatch.setattr(settings, "GROQ_API_KEY", "fake-key")
    monkeypatch.setattr(settings, "AI_MAX_RETRIES", 0)

    async def failing_provider_call(*args, **kwargs):
        raise httpx.ConnectError("Simulated provider outage")

    monkeypatch.setattr(ai_cascade, "_call_gemini", failing_provider_call)
    monkeypatch.setattr(ai_cascade, "_call_openai_compat", failing_provider_call)

    fallback_outputs = {}
    for mode in ("breakdown", "methodology", "critique", "citations"):
        fb_res = await async_client.post(
            f"/api/v1/research/papers/{paper_id}/analyses",
            json={"analysis_mode": mode, "force_regenerate": True},
            headers=headers,
        )
        assert fb_res.status_code == 200
        fb_data = fb_res.json()
        assert fb_data["status"] == "completed"
        assert fb_data["model_provider"] == "evidence_fallback"
        assert fb_data["model_name"] == "evidence_preserving_extraction"
        content = fb_data["content"]
        assert "****" not in content
        assert "[OCR_PAGE_1]" not in content
        assert "[!NOTE]" not in content
        assert "[!WARNING]" not in content
        fallback_outputs[mode] = content

    assert len(set(fallback_outputs.values())) == 4
    assert "### 1. Paper Overview & Metadata" in fallback_outputs["breakdown"]
    assert "multimodal" in fallback_outputs["breakdown"].lower()
    assert "### 9. Architecture Pipeline Diagram" in fallback_outputs["methodology"]
    assert "Author-Acknowledged Limitations" in fallback_outputs["critique"]
    assert "Potential Methodological Weaknesses" in fallback_outputs["critique"]
    assert "```bibtex" in fallback_outputs["citations"]
    assert 'year = "' not in fallback_outputs["citations"]
    assert "Publication Year" in fallback_outputs["citations"]


@pytest.mark.asyncio
async def test_research_qa_persistence_version_isolation_and_indexes(
    async_client: AsyncClient,
    two_users,
    monkeypatch,
):
    from sqlalchemy import inspect
    from app.db.session import engine

    # Ensure research_qa_messages table + composite indexes exist
    async with engine.begin() as conn:
        from app.db.base import Base
        await conn.run_sync(Base.metadata.create_all)

        def _get_indexes(sync_conn):
            insp = inspect(sync_conn)
            return {idx["name"]: idx["column_names"] for idx in insp.get_indexes("research_qa_messages")}

        idx_map = await conn.run_sync(_get_indexes)

    assert "ix_research_qa_user_doc_ver_created" in idx_map
    assert idx_map["ix_research_qa_user_doc_ver_created"] == [
        "user_id",
        "document_id",
        "document_version_id",
        "created_at",
    ]
    assert "ix_research_qa_doc_created" in idx_map
    assert idx_map["ix_research_qa_doc_created"] == ["document_id", "created_at"]

    user_a, user_b = two_users
    headers_a = {"X-User-Id": str(user_a.id)}
    headers_b = {"X-User-Id": str(user_b.id)}

    async def fake_qa_generate(prompt, **kwargs):
        return AIResponse(
            text=(
                "The pipeline forwards prompts via the gateway [EV-1].\n\n"
                "```mermaid\nflowchart TD\n"
                '  User["Client"] --> C["Gateway"]\n'
                '  C -->|"AI/NLU"| D["External Services"]\n'
                "```"
            ),
            provider="mock_llm",
            model="mock-gemini",
        )

    monkeypatch.setattr(ai_cascade, "generate", fake_qa_generate)

    # Upload Paper A (v1), Paper A (v2), and Paper B for User A
    up_a = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("paper_a_v1.pdf", io.BytesIO(_build_pdf_bytes("Gateway forwards AI/NLU requests to External Services.")), "application/pdf")},
        headers=headers_a,
    )
    assert up_a.status_code == 201
    paper_a = up_a.json()
    paper_a_id = paper_a["id"]
    ver_a1_id = paper_a["versions"][0]["id"]

    up_a2 = await async_client.post(
        f"/api/v1/research/papers/{paper_a_id}/versions?async_mode=false",
        files={"file": ("paper_a_v2.pdf", io.BytesIO(_build_pdf_bytes("Paper A v2 adds caching layer.")), "application/pdf")},
        headers=headers_a,
    )
    assert up_a2.status_code == 201
    ver_a2_id = next(v["id"] for v in up_a2.json()["versions"] if v["version_number"] == 2)

    up_b = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("paper_b.pdf", io.BytesIO(_build_pdf_bytes("Completely separate Paper B topic.")), "application/pdf")},
        headers=headers_a,
    )
    assert up_b.status_code == 201
    paper_b_id = up_b.json()["id"]

    # Post Q&A turn specifically against Paper A v1 (with null byte in query to verify sanitization)
    post_res = await async_client.post(
        f"/api/v1/research/papers/{paper_a_id}/qa",
        json={"query": "Draw the gateway\x00 flowchart", "document_version_id": ver_a1_id},
        headers=headers_a,
    )
    assert post_res.status_code == 200
    turn = post_res.json()
    assert turn["user_message"]["role"] == "user"
    assert "\x00" not in turn["user_message"]["content"]
    assert turn["assistant_message"]["role"] == "assistant"
    assert 'C -->|"AI/NLU"| D["External Services"]' in turn["assistant_message"]["content"]
    assert len(turn["assistant_message"]["citations_json"]) >= 1

    # Reload Paper A v1 history -> returns both messages in chronological order
    get_a1 = await async_client.get(
        f"/api/v1/research/papers/{paper_a_id}/qa?version_id={ver_a1_id}",
        headers=headers_a,
    )
    assert get_a1.status_code == 200
    msgs_a1 = get_a1.json()
    assert len(msgs_a1) == 2
    assert [m["role"] for m in msgs_a1] == ["user", "assistant"]

    # Paper A v2, Paper B, and User B MUST NOT see Paper A v1's thread
    get_a2 = await async_client.get(
        f"/api/v1/research/papers/{paper_a_id}/qa?version_id={ver_a2_id}",
        headers=headers_a,
    )
    assert get_a2.status_code == 200
    assert get_a2.json() == []

    get_b = await async_client.get(f"/api/v1/research/papers/{paper_b_id}/qa", headers=headers_a)
    assert get_b.status_code == 200
    assert get_b.json() == []

    get_idor = await async_client.get(f"/api/v1/research/papers/{paper_a_id}/qa", headers=headers_b)
    assert get_idor.status_code == 404

    # Clear Paper A v1 thread
    del_a1 = await async_client.delete(
        f"/api/v1/research/papers/{paper_a_id}/qa?version_id={ver_a1_id}",
        headers=headers_a,
    )
    assert del_a1.status_code == 200
    assert del_a1.json()["deleted"] == 2
    assert (await async_client.get(f"/api/v1/research/papers/{paper_a_id}/qa?version_id={ver_a1_id}", headers=headers_a)).json() == []


@pytest.mark.asyncio
async def test_stale_fallback_analysis_auto_upgrades_when_ai_recovers(
    async_client: AsyncClient,
    two_users,
    monkeypatch,
):
    user_a, _ = two_users
    headers = {"X-User-Id": str(user_a.id)}

    up_res = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("upgrade_test.pdf", io.BytesIO(_build_pdf_bytes("Transformer uses multi-head attention [1].")), "application/pdf")},
        headers=headers,
    )
    assert up_res.status_code == 201
    paper_id = up_res.json()["id"]

    # 1. AI down -> persists fallback revision #1
    async def down_generate(prompt, **kwargs):
        raise RuntimeError("Simulated temporary outage")

    monkeypatch.setattr(ai_cascade, "generate", down_generate)
    r1 = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/analyses",
        json={"analysis_mode": "methodology", "force_regenerate": False},
        headers=headers,
    )
    assert r1.status_code == 200
    assert r1.json()["model_provider"] == "evidence_fallback"
    assert r1.json()["revision_number"] == 1

    # 2. Still down -> returns existing fallback rev #1 without creating duplicate fallback rev #2
    r2 = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/analyses",
        json={"analysis_mode": "methodology", "force_regenerate": False},
        headers=headers,
    )
    assert r2.status_code == 200
    assert r2.json()["id"] == r1.json()["id"]
    assert r2.json()["revision_number"] == 1

    # 3. AI recovers -> force_regenerate=False auto-upgrades stale fallback to rev #2
    async def healthy_generate(prompt, **kwargs):
        return AIResponse(
            text="### 1. Research Approach & Experimental Design\nMulti-head attention design [EV-1].",
            provider="mock_recovered",
            model="mock-healthy-1",
        )

    monkeypatch.setattr(ai_cascade, "generate", healthy_generate)
    r3 = await async_client.post(
        f"/api/v1/research/papers/{paper_id}/analyses",
        json={"analysis_mode": "methodology", "force_regenerate": False},
        headers=headers,
    )
    assert r3.status_code == 200
    assert r3.json()["model_provider"] == "mock_recovered"
    assert r3.json()["revision_number"] == 2
    assert r3.json()["was_cached"] is False


def test_normalize_collapsed_single_line_mermaid_edges():
    from app.services.diagrams import normalize_mermaid_block, sanitize_mermaid_source, validate_mermaid_diagram
    from app.services.research import validate_and_normalize_research_output
    from app.models.entities import Document
    import uuid

    collapsed = (
        "### 9. Architecture Pipeline Diagram\n"
        "```mermaid\n"
        'flowchart TD A["Paper PDF"] --> B["OCR Indexer"] B["OCR Indexer"] -->|"weights"| C["Retriever"] C --> D["Synthesis"]\n'
        "```"
    )
    doc = Document(id=uuid.uuid4(), original_filename="arch.pdf", display_name="Architecture Paper")
    normalized_md = validate_and_normalize_research_output(collapsed, "breakdown", doc)
    assert "flowchart TD\n" in normalized_md
    assert 'A["Paper PDF"] --> B["OCR Indexer"]\n' in normalized_md
    assert 'B["OCR Indexer"] -->|"weights"| C["Retriever"]\n' in normalized_md
    assert 'C --> D["Synthesis"]' in normalized_md

    raw_single = 'flowchart TD A["Paper PDF"] --> B["OCR Indexer"] B["OCR Indexer"] -->|"weights"| C["Retriever"] C --> D["Synthesis"]'
    norm_only = normalize_mermaid_block(raw_single)
    assert norm_only.splitlines() == [
        "flowchart TD",
        'A["Paper PDF"] --> B["OCR Indexer"]',
        'B["OCR Indexer"] -->|"weights"| C["Retriever"]',
        'C --> D["Synthesis"]',
    ]
    sanitized = sanitize_mermaid_source(raw_single)
    val = validate_mermaid_diagram(sanitized)
    assert val.valid is True
    assert val.edge_count == 3






