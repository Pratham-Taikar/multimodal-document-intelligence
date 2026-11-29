"""Tests for null-byte sanitization and transaction rollback handling.

Verifies:
1. sanitize_null_bytes and sanitize_text strip \\x00 and \\u0000 from strings, dicts, lists, tuples.
2. Valid Unicode characters (accents, emojis, symbols) are preserved intact.
3. Extracted elements, evidence chunks, and visual assets sanitize content on creation.
4. DocumentEvidence containing sanitized strings persists to PostgreSQL without CharacterNotInRepertoireError.
5. Ingestion pipeline handles failures with proper rollback, preventing PendingRollbackError.
"""

import uuid
import pytest
from unittest.mock import patch
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine, async_sessionmaker
from sqlalchemy.pool import NullPool
from sqlalchemy import select

from app.core.config import settings
from app.core.sanitizer import sanitize_null_bytes, sanitize_text
from app.parsers.chunker import ExtractedElement, EvidenceChunk
from app.parsers.document_parser import ExtractedVisualAsset
from app.models.entities import User, Subject, Document, DocumentVersion, DocumentEvidence
from app.ingestion.pipeline import _process_version_in_session


@pytest.fixture
async def db_session():
    """Async SQLAlchemy session fixture with NullPool."""
    test_engine = create_async_engine(
        settings.DATABASE_URL,
        poolclass=NullPool,
    )
    test_factory = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    async with test_factory() as session:
        yield session
    await test_engine.dispose()


def test_sanitize_null_bytes_primitives_and_nested_structures():
    # Plain strings
    raw = "Normal text with \x00 null \u0000 bytes and valid Unicode: café, π, 🚀"
    cleaned = sanitize_null_bytes(raw)
    assert "\x00" not in cleaned
    assert "\u0000" not in cleaned
    assert "café, π, 🚀" in cleaned
    assert cleaned == "Normal text with  null  bytes and valid Unicode: café, π, 🚀"

    # Non-string primitives preserved
    assert sanitize_null_bytes(12345) == 12345
    assert sanitize_null_bytes(3.14159) == 3.14159
    assert sanitize_null_bytes(True) is True
    assert sanitize_null_bytes(None) is None

    # Nested dictionaries
    raw_dict = {
        "title\x00": "Doc \x00 Title",
        "nested": {
            "caption": "Figure \x00 1",
            "list": ["item \x00 1", {"sub": "deep \x00 value"}],
            "count": 42,
        },
    }
    cleaned_dict = sanitize_null_bytes(raw_dict)
    assert "title" in cleaned_dict
    assert cleaned_dict["title"] == "Doc  Title"
    assert cleaned_dict["nested"]["caption"] == "Figure  1"
    assert cleaned_dict["nested"]["list"][0] == "item  1"
    assert cleaned_dict["nested"]["list"][1]["sub"] == "deep  value"
    assert cleaned_dict["nested"]["count"] == 42

    # Tuples
    raw_tuple = ("a\x00", "b", 99)
    cleaned_tuple = sanitize_null_bytes(raw_tuple)
    assert cleaned_tuple == ("a", "b", 99)


def test_dataclasses_auto_sanitize():
    elem = ExtractedElement(
        element_id="elem_\x00_1",
        element_type="paragraph\x00",
        content="Evidence text with \x00 null bytes",
        page_number=1,
        source_origin="pdf\x00",
        parser_metadata={"meta\x00": "val\x00"},
        bounding_box={"x\x00": 10},
    )
    assert "\x00" not in elem.element_id
    assert "\x00" not in elem.element_type
    assert "\x00" not in elem.content
    assert "\x00" not in elem.source_origin
    assert "meta" in elem.parser_metadata
    assert elem.parser_metadata["meta"] == "val"

    chunk = EvidenceChunk(
        chunk_index=0,
        content="Chunk \x00 content",
        page_number=1,
        element_id="elem_\x00_1",
        element_type="paragraph",
        source_origin="ocr\x00",
        parser_metadata={"k": "v\x00"},
    )
    assert "\x00" not in chunk.content
    assert "\x00" not in chunk.source_origin
    assert chunk.parser_metadata["k"] == "v"

    asset = ExtractedVisualAsset(
        ref_id="fig_\x00_1",
        asset_type="figure",
        data=b"fakeimagebytes",
        mime_type="image/png",
        page_number=1,
        caption="Caption \x00 text",
        ocr_text="OCR \x00 text",
        asset_metadata={"notes": "some \x00 note"},
    )
    assert "\x00" not in asset.ref_id
    assert "\x00" not in asset.caption
    assert "\x00" not in asset.ocr_text
    assert asset.asset_metadata["notes"] == "some  note"


@pytest.mark.asyncio
async def test_database_persistence_with_null_bytes_sanitized(db_session: AsyncSession):
    # Setup test hierarchy
    user = User(
        id=uuid.uuid4(),
        email=f"sanitizer_test_{uuid.uuid4().hex[:6]}@example.com",
        name="Sanitizer Test User",
    )
    subject = Subject(
        id=uuid.uuid4(),
        user_id=user.id,
        name="Sanitization Subject",
    )
    doc = Document(
        id=uuid.uuid4(),
        subject_id=subject.id,
        user_id=user.id,
        original_filename="doc_null.pdf",
        display_name="Doc With Potential Nulls",
        file_type="pdf",
        mime_type="application/pdf",
        file_size_bytes=1024,
        content_hash="dummyhash1",
        storage_key="test/doc_null.pdf",
    )
    version = DocumentVersion(
        id=uuid.uuid4(),
        document_id=doc.id,
        version_number=1,
        storage_key="test/doc_null_v1.pdf",
        file_size_bytes=1024,
        content_hash="dummyhash1",
    )

    db_session.add(user)
    db_session.add(subject)
    db_session.add(doc)
    db_session.add(version)
    await db_session.commit()

    # Create evidence containing raw null bytes before sanitization
    raw_content = "Extracted OCR text with \x00 null byte and UTF-8 symbols: ä, ö, ü, ∑, 🔍"
    sanitized_content = sanitize_text(raw_content)

    evidence = DocumentEvidence(
        id=uuid.uuid4(),
        document_version_id=version.id,
        chunk_index=0,
        content=sanitized_content,
        element_type="paragraph",
        source_origin="ocr",
        page_number=1,
        parser_metadata=sanitize_null_bytes({"raw_scan": "data\x00123"}),
    )

    db_session.add(evidence)
    # This must NOT raise CharacterNotInRepertoireError
    await db_session.commit()

    # Verify retrieval
    res = await db_session.execute(
        select(DocumentEvidence).where(DocumentEvidence.id == evidence.id)
    )
    fetched = res.scalar_one_or_none()
    assert fetched is not None
    assert "\x00" not in fetched.content
    assert "ä, ö, ü, ∑, 🔍" in fetched.content
    assert fetched.parser_metadata["raw_scan"] == "data123"


@pytest.mark.asyncio
async def test_pipeline_rollback_avoids_pending_rollback_error(db_session: AsyncSession):
    user = User(
        id=uuid.uuid4(),
        email=f"rollback_test_{uuid.uuid4().hex[:6]}@example.com",
        name="Rollback Test User",
    )
    subject = Subject(
        id=uuid.uuid4(),
        user_id=user.id,
        name="Rollback Test Subject",
    )
    doc = Document(
        id=uuid.uuid4(),
        subject_id=subject.id,
        user_id=user.id,
        original_filename="failing_file.pdf",
        display_name="Rollback Test Doc",
        file_type="pdf",
        mime_type="application/pdf",
        file_size_bytes=512,
        content_hash="dummyhashfail",
        storage_key="test/failing_file.pdf",
    )
    version = DocumentVersion(
        id=uuid.uuid4(),
        document_id=doc.id,
        version_number=1,
        storage_key="test/failing_file_v1.pdf",
        file_size_bytes=512,
        content_hash="dummyhashfail",
    )

    db_session.add(user)
    db_session.add(subject)
    db_session.add(doc)
    db_session.add(version)
    await db_session.commit()

    # Mock storage_adapter.read_bytes to raise an exception
    with patch(
        "app.ingestion.pipeline.storage_adapter.read_bytes",
        side_effect=RuntimeError("Simulated storage read failure"),
    ):
        result_version = await _process_version_in_session(
            session=db_session,
            version_id=version.id,
            commit_each_stage=True,
            gemini_api_key=None,
            groq_api_key=None,
            enable_vision_enrichment=False,
        )

        assert result_version is not None
        assert result_version.processing_status == "failed"

    # After exception and rollback, verify the session is clean and failure status was recorded
    res = await db_session.execute(
        select(DocumentVersion).where(DocumentVersion.id == version.id)
    )
    persisted_version = res.scalar_one()
    assert persisted_version.processing_status == "failed"
    assert "Simulated storage read failure" in (persisted_version.processing_error or "")
