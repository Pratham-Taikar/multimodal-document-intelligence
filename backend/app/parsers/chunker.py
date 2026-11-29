"""Evidence-first semantic chunking and native/OCR deduplication utilities."""

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Set

from app.core.sanitizer import sanitize_null_bytes, sanitize_text


_WHITESPACE_RE = re.compile(r"\s+")
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n{2,}")


@dataclass
class ExtractedElement:
    """Raw extracted structural element prior to chunking."""
    content: str
    page_number: Optional[int] = None
    slide_number: Optional[int] = None
    element_id: Optional[str] = None
    element_type: str = "text_block"  # text_block, heading, table, diagram, figure, image, ocr_page
    source_origin: str = "native"     # native, ocr, vision, hybrid
    confidence_score: Optional[float] = None
    bounding_box: Optional[Dict[str, Any]] = None
    visual_asset_ref: Optional[str] = None
    parser_metadata: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.content:
            self.content = sanitize_text(self.content)
        if self.element_id:
            self.element_id = sanitize_text(self.element_id)
        if self.element_type:
            self.element_type = sanitize_text(self.element_type)
        if self.source_origin:
            self.source_origin = sanitize_text(self.source_origin)
        if self.parser_metadata:
            self.parser_metadata = sanitize_null_bytes(self.parser_metadata)
        if self.bounding_box:
            self.bounding_box = sanitize_null_bytes(self.bounding_box)


@dataclass
class EvidenceChunk:
    """Stable, traceable evidence chunk ready for persistence and indexing."""
    chunk_index: int
    content: str
    page_number: Optional[int] = None
    slide_number: Optional[int] = None
    element_id: Optional[str] = None
    element_type: str = "text_block"
    source_origin: str = "native"
    confidence_score: Optional[float] = None
    bounding_box: Optional[Dict[str, Any]] = None
    visual_asset_ref: Optional[str] = None
    parser_metadata: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.content:
            self.content = sanitize_text(self.content)
        if self.element_id:
            self.element_id = sanitize_text(self.element_id)
        if self.element_type:
            self.element_type = sanitize_text(self.element_type)
        if self.source_origin:
            self.source_origin = sanitize_text(self.source_origin)
        if self.parser_metadata:
            self.parser_metadata = sanitize_null_bytes(self.parser_metadata)
        if self.bounding_box:
            self.bounding_box = sanitize_null_bytes(self.bounding_box)


def normalize_for_dedup(text: str) -> str:
    return _WHITESPACE_RE.sub(" ", (text or "").lower()).strip()


def _token_set(text: str) -> Set[str]:
    return {tok for tok in re.findall(r"[a-z0-9]{2,}", text.lower())}


def is_redundant_ocr_text(ocr_text: str, native_text: str, threshold: float = 0.78) -> bool:
    """Return True when OCR output substantially duplicates native extracted text on the same page."""
    clean_ocr = normalize_for_dedup(ocr_text)
    clean_native = normalize_for_dedup(native_text)
    if not clean_ocr:
        return True
    if not clean_native:
        return False
    if clean_ocr in clean_native:
        return True

    ocr_tokens = _token_set(clean_ocr)
    native_tokens = _token_set(clean_native)
    if not ocr_tokens:
        return True

    overlap = len(ocr_tokens & native_tokens) / len(ocr_tokens)
    return overlap >= threshold


def _split_long_text(text: str, target_chars: int = 750, overlap_chars: int = 120) -> List[str]:
    text = text.strip()
    if len(text) <= target_chars:
        return [text] if text else []

    units = [u.strip() for u in _SENTENCE_SPLIT_RE.split(text) if u.strip()]
    if len(units) <= 1:
        # Hard window split with overlap when no sentence boundaries exist
        chunks: List[str] = []
        start = 0
        step = max(200, target_chars - overlap_chars)
        while start < len(text):
            end = min(len(text), start + target_chars)
            piece = text[start:end].strip()
            if piece:
                chunks.append(piece)
            if end >= len(text):
                break
            start += step
        return chunks

    chunks = []
    current_parts: List[str] = []
    current_len = 0

    for unit in units:
        if current_len + len(unit) + 1 > target_chars and current_parts:
            chunk_text = " ".join(current_parts).strip()
            chunks.append(chunk_text)
            # Carry tail overlap into next chunk
            tail = chunk_text[-overlap_chars:].strip() if overlap_chars > 0 else ""
            current_parts = [tail] if tail else []
            current_len = len(tail)

        if len(unit) > target_chars:
            if current_parts:
                chunks.append(" ".join(current_parts).strip())
                current_parts = []
                current_len = 0
            chunks.extend(_split_long_text(unit, target_chars=target_chars, overlap_chars=overlap_chars))
        else:
            current_parts.append(unit)
            current_len += len(unit) + 1

    if current_parts:
        final = " ".join(current_parts).strip()
        if final:
            chunks.append(final)

    return chunks


def _merge_boxes(box_a: Optional[Dict[str, Any]], box_b: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if not box_a:
        return box_b
    if not box_b:
        return box_a
    if box_a.get("normalized") and box_b.get("normalized"):
        return {
            "x0": round(min(float(box_a.get("x0", 0.0)), float(box_b.get("x0", 0.0))), 4),
            "y0": round(min(float(box_a.get("y0", 0.0)), float(box_b.get("y0", 0.0))), 4),
            "x1": round(max(float(box_a.get("x1", 1.0)), float(box_b.get("x1", 1.0))), 4),
            "y1": round(max(float(box_a.get("y1", 1.0)), float(box_b.get("y1", 1.0))), 4),
            "normalized": True,
        }
    return box_a


def build_evidence_chunks(
    elements: List[ExtractedElement],
    target_chars: int = 750,
    overlap_chars: int = 120,
) -> List[EvidenceChunk]:
    """
    Convert extracted page/slide elements into traceable, bounded evidence chunks.
    Merges small contiguous text blocks on the same page/slide and origin while keeping
    tables, diagrams, and visual items distinct.
    """
    chunks: List[EvidenceChunk] = []
    seen_normalized: Set[str] = set()

    buffer_el: Optional[ExtractedElement] = None

    def flush_buffer() -> None:
        nonlocal buffer_el
        if not buffer_el or not buffer_el.content.strip():
            buffer_el = None
            return
        for piece in _split_long_text(buffer_el.content, target_chars=target_chars, overlap_chars=overlap_chars):
            norm = normalize_for_dedup(piece)
            if not norm or norm in seen_normalized:
                continue
            seen_normalized.add(norm)
            idx = len(chunks)
            chunks.append(
                EvidenceChunk(
                    chunk_index=idx,
                    content=piece,
                    page_number=buffer_el.page_number,
                    slide_number=buffer_el.slide_number,
                    element_id=buffer_el.element_id or f"ev_{idx + 1}",
                    element_type=buffer_el.element_type,
                    source_origin=buffer_el.source_origin,
                    confidence_score=buffer_el.confidence_score,
                    bounding_box=buffer_el.bounding_box,
                    visual_asset_ref=buffer_el.visual_asset_ref,
                    parser_metadata=dict(buffer_el.parser_metadata),
                )
            )
        buffer_el = None

    for el in elements:
        text = (el.content or "").strip()
        if not text:
            continue

        is_mergeable = el.element_type in ("text_block", "heading")
        if (
            buffer_el is not None
            and is_mergeable
            and buffer_el.element_type in ("text_block", "heading")
            and buffer_el.page_number == el.page_number
            and buffer_el.slide_number == el.slide_number
            and buffer_el.source_origin == el.source_origin
            and buffer_el.visual_asset_ref == el.visual_asset_ref
            and len(buffer_el.content) + len(text) + 2 <= target_chars
        ):
            buffer_el.content = f"{buffer_el.content}\n{text}".strip()
            buffer_el.element_type = "text_block"
            buffer_el.bounding_box = _merge_boxes(buffer_el.bounding_box, el.bounding_box)
        else:
            flush_buffer()
            buffer_el = ExtractedElement(
                content=text,
                page_number=el.page_number,
                slide_number=el.slide_number,
                element_id=el.element_id,
                element_type=el.element_type,
                source_origin=el.source_origin,
                confidence_score=el.confidence_score,
                bounding_box=el.bounding_box,
                visual_asset_ref=el.visual_asset_ref,
                parser_metadata=dict(el.parser_metadata),
            )

    flush_buffer()
    return chunks

