"""Tests for CPU OCR, Mixed Native/OCR Reconciliation, Visual Retrieval, and Secure Asset Access."""

import io
import uuid
import pytest
import pymupdf
from PIL import Image, ImageDraw
from httpx import AsyncClient
from sqlalchemy import select

from app.db.session import async_session_factory
from app.models.entities import DocumentEvidence, DocumentVersion, User
from app.parsers.chunker import is_redundant_ocr_text
from app.services.ai_cascade import AIResponse, ai_cascade


def _draw_diagram_png(lines: list[str], size=(640, 260)) -> bytes:
    img = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(img)
    # Draw simple architecture boxes and arrows
    draw.rectangle([30, 30, 590, 220], outline="black", width=3)
    draw.rectangle([50, 60, 250, 180], outline="blue", width=2)
    draw.rectangle([340, 60, 560, 180], outline="green", width=2)
    draw.line([250, 120, 340, 120], fill="black", width=3)
    y = 95
    for idx, line in enumerate(lines):
        x = 65 if idx == 0 else 355
        draw.text((x, y), line, fill="black")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _scanned_pdf_from_png(png_bytes: bytes) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page(width=640, height=300)
    page.insert_image(pymupdf.Rect(0, 0, 640, 300), stream=png_bytes)
    raw = doc.tobytes()
    doc.close()
    return raw


def _mixed_pdf_with_diagram(native_text: str, diagram_png: bytes, scanned_png: bytes) -> bytes:
    doc = pymupdf.open()
    # Page 1: Native text + embedded diagram figure
    p1 = doc.new_page(width=640, height=480)
    p1.insert_text((40, 50), native_text, fontsize=12)
    p1.insert_image(pymupdf.Rect(40, 120, 580, 380), stream=diagram_png)
    # Page 2: Pure scanned image page (no native text)
    p2 = doc.new_page(width=640, height=300)
    p2.insert_image(pymupdf.Rect(0, 0, 640, 300), stream=scanned_png)
    raw = doc.tobytes()
    doc.close()
    return raw


@pytest.fixture
async def ocr_users():
    u1 = User(id=uuid.uuid4(), email=f"ocr_a_{uuid.uuid4().hex[:6]}@test.local", name="OCR User A")
    u2 = User(id=uuid.uuid4(), email=f"ocr_b_{uuid.uuid4().hex[:6]}@test.local", name="OCR User B")
    async with async_session_factory() as session:
        session.add_all([u1, u2])
        await session.commit()
        await session.refresh(u1)
        await session.refresh(u2)
    return u1, u2


def test_native_ocr_deduplication_helper():
    native = "Neural networks optimize weights through gradient descent backpropagation."
    dup_ocr = "Neural networks optimize weights through gradient descent backpropagation"
    unique_ocr = "ENCODER BLOCK -> LATENT VECTOR -> DECODER"
    assert is_redundant_ocr_text(dup_ocr, native) is True
    assert is_redundant_ocr_text(unique_ocr, native) is False


@pytest.mark.asyncio
async def test_scanned_pdf_ocr_and_visual_asset_security(
    async_client: AsyncClient,
    ocr_users,
    monkeypatch,
):
    user_a, user_b = ocr_users
    headers_a = {"X-User-Id": str(user_a.id)}
    headers_b = {"X-User-Id": str(user_b.id)}

    async def fake_generate(prompt, **kwargs):
        return AIResponse(
            text="The scanned architecture diagram connects GATEWAY to STORAGE [EV-1].",
            provider="mock_vision",
            model="mock-vision-1",
        )

    monkeypatch.setattr(ai_cascade, "generate", fake_generate)

    # 1. Scanned PDF (image-only page)
    scanned_png = _draw_diagram_png(["GATEWAY", "STORAGE"])
    scanned_pdf = _scanned_pdf_from_png(scanned_png)

    up_res = await async_client.post(
        "/api/v1/research/papers/upload?async_mode=false",
        files={"file": ("scanned_architecture.pdf", io.BytesIO(scanned_pdf), "application/pdf")},
        headers=headers_a,
    )
    assert up_res.status_code == 201
    doc = up_res.json()
    doc_id = doc["id"]
    ver_id = doc["versions"][0]["id"]
    assert doc["processing_status"] == "completed"

    # Verify OCR evidence and visual assets were persisted
    detail_res = await async_client.get(f"/api/v1/research/papers/{doc_id}", headers=headers_a)
    assert detail_res.status_code == 200
    detail = detail_res.json()
    assert detail["evidence_count"] >= 1
    assert len(detail["visual_assets"]) >= 1

    async with async_session_factory() as session:
        ev_rows = (
            await session.execute(
                select(DocumentEvidence).where(DocumentEvidence.document_version_id == uuid.UUID(ver_id))
            )
        ).scalars().all()
        assert any(e.source_origin == "ocr" for e in ev_rows)
        combined_text = " ".join(e.content.upper() for e in ev_rows)
        assert "GATEWAY" in combined_text or "STORAGE" in combined_text

    # 2. Visual query retrieves original visual asset with valid provenance
    vq_res = await async_client.post(
        "/api/v1/rag/query",
        json={"query": "Explain the architecture diagram on page 1", "document_id": doc_id},
        headers=headers_a,
    )
    assert vq_res.status_code == 200
    vq = vq_res.json()
    assert vq["is_visual_query"] is True
    assert len(vq["visual_assets"]) >= 1
    asset = vq["visual_assets"][0]
    assert asset["document_id"] == doc_id
    assert asset["document_version_id"] == ver_id

    # 3. Owner can fetch visual asset; unauthorized user gets 404
    asset_ok = await async_client.get(asset["url"], headers=headers_a)
    assert asset_ok.status_code == 200
    assert asset_ok.headers["content-type"].startswith("image/")
    assert len(asset_ok.content) > 100

    asset_denied = await async_client.get(asset["url"], headers=headers_b)
    assert asset_denied.status_code == 404


@pytest.mark.asyncio
async def test_mixed_pdf_and_standalone_image_ingestion(
    async_client: AsyncClient,
    ocr_users,
    monkeypatch,
):
    user_a, _ = ocr_users
    headers_a = {"X-User-Id": str(user_a.id)}

    async def fake_generate(prompt, **kwargs):
        return AIResponse(
            text="Figure 1 illustrates the PIPELINE flow from INGEST to INDEX [EV-1].",
            provider="mock_vision",
            model="mock-vision",
        )

    monkeypatch.setattr(ai_cascade, "generate", fake_generate)

    # Create subject
    sub_res = await async_client.post(
        "/api/v1/subjects",
        json={"name": "Computer Vision"},
        headers=headers_a,
    )
    subject_id = sub_res.json()["id"]

    # Mixed PDF: Page 1 native text + diagram; Page 2 scanned image
    diagram_png = _draw_diagram_png(["INGEST", "INDEX"])
    scanned_png = _draw_diagram_png(["SCANNED", "APPENDIX"])
    mixed_pdf = _mixed_pdf_with_diagram(
        "Figure 1: System Pipeline Overview. Native text describes indexing stages.",
        diagram_png,
        scanned_png,
    )

    up_mixed = await async_client.post(
        f"/api/v1/documents/{subject_id}/upload?async_mode=false",
        files={"file": ("mixed_lecture.pdf", io.BytesIO(mixed_pdf), "application/pdf")},
        headers=headers_a,
    )
    assert up_mixed.status_code == 201
    mixed_doc = up_mixed.json()
    assert mixed_doc["processing_status"] == "completed"
    ver_id = mixed_doc["versions"][0]["id"]

    async with async_session_factory() as session:
        evs = (
            await session.execute(
                select(DocumentEvidence).where(DocumentEvidence.document_version_id == uuid.UUID(ver_id))
            )
        ).scalars().all()
        page1_native = [e for e in evs if e.page_number == 1 and e.source_origin == "native"]
        page2_ocr = [e for e in evs if e.page_number == 2 and e.source_origin == "ocr"]
        assert len(page1_native) >= 1
        assert len(page2_ocr) >= 1
        # Page 1 should not contain duplicate native text chunks
        p1_contents = [e.content for e in page1_native]
        assert len(p1_contents) == len(set(p1_contents))

    # Standalone image upload
    img_up = await async_client.post(
        f"/api/v1/documents/{subject_id}/upload?async_mode=false",
        files={"file": ("pipeline_diagram.png", io.BytesIO(diagram_png), "image/png")},
        headers=headers_a,
    )
    assert img_up.status_code == 201
    img_doc = img_up.json()
    assert img_doc["processing_status"] == "completed"

    assets_res = await async_client.get(
        f"/api/v1/documents/{subject_id}/{img_doc['id']}/assets",
        headers=headers_a,
    )
    assert assets_res.status_code == 200
    assert len(assets_res.json()) == 1

