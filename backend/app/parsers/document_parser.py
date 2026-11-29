"""Unified multimodal document parser for PDF, DOCX, PPTX, TXT, and Image files."""

import io
import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import pymupdf
from PIL import Image
from docx import Document as DocxDocument
from pptx import Presentation

from app.core.logging import logger
from app.core.sanitizer import sanitize_null_bytes, sanitize_text
from app.parsers.chunker import (
    EvidenceChunk,
    ExtractedElement,
    build_evidence_chunks,
    is_redundant_ocr_text,
)
from app.parsers.ocr import ocr_adapter


_CAPTION_RE = re.compile(
    r"(?:^|\n)\s*((?:fig(?:ure)?|diagram|chart|graph|table|architecture|flowchart|scheme)\s*\.?\s*\d*[:.\-]?\s*[^\n]{0,200})",
    re.IGNORECASE,
)


@dataclass
class ExtractedVisualAsset:
    """Visual asset extracted from a document (rendered page, embedded figure, or uploaded image)."""
    ref_id: str
    asset_type: str  # page_render, embedded_image, figure, diagram, chart, table_crop, uploaded_image
    data: bytes
    mime_type: str
    page_number: Optional[int] = None
    slide_number: Optional[int] = None
    width: Optional[int] = None
    height: Optional[int] = None
    bounding_box: Optional[Dict[str, Any]] = None
    caption: Optional[str] = None
    ocr_text: Optional[str] = None
    asset_metadata: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.ref_id:
            self.ref_id = sanitize_text(self.ref_id)
        if self.asset_type:
            self.asset_type = sanitize_text(self.asset_type)
        if self.mime_type:
            self.mime_type = sanitize_text(self.mime_type)
        if self.caption:
            self.caption = sanitize_text(self.caption)
        if self.ocr_text:
            self.ocr_text = sanitize_text(self.ocr_text)
        if self.asset_metadata:
            self.asset_metadata = sanitize_null_bytes(self.asset_metadata)
        if self.bounding_box:
            self.bounding_box = sanitize_null_bytes(self.bounding_box)


@dataclass
class ParsedDocumentResult:
    """Full parsed representation of a document version."""
    page_count: int
    elements: List[ExtractedElement]
    chunks: List[EvidenceChunk]
    visual_assets: List[ExtractedVisualAsset]
    extraction_metadata: Dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if self.extraction_metadata:
            self.extraction_metadata = sanitize_null_bytes(self.extraction_metadata)


def _format_table_markdown(rows: List[List[Any]]) -> str:
    cleaned_rows: List[List[str]] = []
    for row in rows:
        cells = [re.sub(r"\s+", " ", str(c or "")).strip().replace("|", "\\|") for c in row]
        if any(cells):
            cleaned_rows.append(cells)
    if not cleaned_rows:
        return ""
    col_count = max(len(r) for r in cleaned_rows)
    padded = [r + [""] * (col_count - len(r)) for r in cleaned_rows]
    header = "| " + " | ".join(padded[0]) + " |"
    sep = "| " + " | ".join(["---"] * col_count) + " |"
    body = ["| " + " | ".join(r) + " |" for r in padded[1:]]
    return "\n".join([header, sep, *body])


def _find_nearby_caption(page_text: str) -> Optional[str]:
    match = _CAPTION_RE.search(page_text or "")
    if match:
        return match.group(1).strip()
    return None


def _classify_visual_type(caption: Optional[str], ocr_text: Optional[str]) -> str:
    combined = f"{caption or ''} {ocr_text or ''}".lower()
    if any(w in combined for w in ("architecture", "flowchart", "pipeline", "diagram", "circuit", "workflow")):
        return "diagram"
    if any(w in combined for w in ("chart", "graph", "plot", "histogram", "bar", "curve")):
        return "chart"
    if any(w in combined for w in ("fig.", "figure")):
        return "figure"
    if "table" in combined:
        return "table_crop"
    return "embedded_image"


async def parse_pdf(file_bytes: bytes, filename: str) -> ParsedDocumentResult:
    """Parse PDF pages for native text, tables, embedded figures, and OCR on scanned/visual pages."""
    elements: List[ExtractedElement] = []
    visual_assets: List[ExtractedVisualAsset] = []
    ocr_pages_count = 0
    native_pages_count = 0
    embedded_images_count = 0

    doc = pymupdf.open(stream=file_bytes, filetype="pdf")
    try:
        page_count = len(doc)
        for page_idx in range(page_count):
            page = doc[page_idx]
            page_num = page_idx + 1
            rect = page.rect
            pw = float(rect.width) or 1.0
            ph = float(rect.height) or 1.0

            # 1. Native text blocks with exact normalized bounding boxes
            raw_blocks = page.get_text("blocks", sort=True) or []
            native_blocks_text: List[str] = []
            page_elements: List[ExtractedElement] = []

            for b_idx, blk in enumerate(raw_blocks):
                if len(blk) < 5:
                    continue
                x0, y0, x1, y1, text = float(blk[0]), float(blk[1]), float(blk[2]), float(blk[3]), str(blk[4] or "")
                block_type = blk[6] if len(blk) > 6 else 0
                if block_type != 0:  # skip image placeholder blocks
                    continue
                text_clean = text.strip()
                if not text_clean:
                    continue
                native_blocks_text.append(text_clean)
                bbox = {
                    "x0": round(max(0.0, x0 / pw), 4),
                    "y0": round(max(0.0, y0 / ph), 4),
                    "x1": round(min(1.0, x1 / pw), 4),
                    "y1": round(min(1.0, y1 / ph), 4),
                    "page_width": round(pw, 1),
                    "page_height": round(ph, 1),
                    "normalized": True,
                }
                page_elements.append(
                    ExtractedElement(
                        content=text_clean,
                        page_number=page_num,
                        element_id=f"p{page_num}_blk_{b_idx + 1}",
                        element_type="text_block",
                        source_origin="native",
                        confidence_score=1.0,
                        bounding_box=bbox,
                        parser_metadata={"filename": filename, "page_number": page_num},
                    )
                )

            # 2. Detect native tables
            try:
                tables = page.find_tables()
                if tables and getattr(tables, "tables", None):
                    for t_idx, tbl in enumerate(tables.tables):
                        md = _format_table_markdown(tbl.extract() or [])
                        if md:
                            tb = tbl.bbox
                            tb_box = {
                                "x0": round(max(0.0, tb[0] / pw), 4),
                                "y0": round(max(0.0, tb[1] / ph), 4),
                                "x1": round(min(1.0, tb[2] / pw), 4),
                                "y1": round(min(1.0, tb[3] / ph), 4),
                                "normalized": True,
                            }
                            page_elements.append(
                                ExtractedElement(
                                    content=f"Table on Page {page_num}:\n{md}",
                                    page_number=page_num,
                                    element_id=f"p{page_num}_tbl_{t_idx + 1}",
                                    element_type="table",
                                    source_origin="native",
                                    confidence_score=1.0,
                                    bounding_box=tb_box,
                                    parser_metadata={"filename": filename, "page_number": page_num, "is_table": True},
                                )
                            )
            except Exception as tbl_err:
                logger.debug(f"Table detection skipped on page {page_num}: {tbl_err}")

            native_page_text = "\n".join(native_blocks_text)
            native_alnum = sum(ch.isalnum() for ch in native_page_text)
            needs_ocr = native_alnum < 40
            page_images = page.get_images(full=True) or []
            drawings = page.get_drawings() or []
            has_vector_diagram = len(drawings) >= 12
            has_visuals = len(page_images) > 0 or has_vector_diagram or needs_ocr

            if native_alnum >= 40:
                native_pages_count += 1

            # 3. Render full page image when visuals exist, OCR is needed, or within preview limit
            page_render_ref: Optional[str] = None
            page_render_bytes: Optional[bytes] = None
            if has_visuals or page_num <= 25:
                dpi = 150 if (needs_ocr or has_visuals) else 110
                pix = page.get_pixmap(dpi=dpi, alpha=False)
                page_render_bytes = pix.tobytes("png")
                page_render_ref = f"page_{page_num}_render"
                caption = _find_nearby_caption(native_page_text) if has_visuals else None
                visual_assets.append(
                    ExtractedVisualAsset(
                        ref_id=page_render_ref,
                        asset_type="page_render",
                        data=page_render_bytes,
                        mime_type="image/png",
                        page_number=page_num,
                        width=pix.width,
                        height=pix.height,
                        bounding_box={"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0, "normalized": True},
                        caption=caption,
                        asset_metadata={
                            "has_embedded_images": len(page_images) > 0,
                            "has_vector_diagram": has_vector_diagram,
                            "needs_ocr": needs_ocr,
                        },
                    )
                )

            # Link native elements on visual pages to the page_render_ref as secondary locator
            if has_visuals and page_render_ref:
                for el in page_elements:
                    el.visual_asset_ref = page_render_ref

            elements.extend(page_elements)

            # If page has a vector diagram (flowchart/architecture drawn with paths rather than raster image),
            # ensure at least one diagram element links cleanly to page_render_ref.
            if has_vector_diagram and page_render_ref:
                caption = _find_nearby_caption(native_page_text) or f"Vector diagram or chart on Page {page_num}"
                elements.append(
                    ExtractedElement(
                        content=f"[Visual Diagram/Chart on Page {page_num}] {caption}",
                        page_number=page_num,
                        element_id=f"p{page_num}_vec_diagram",
                        element_type="diagram",
                        source_origin="native",
                        confidence_score=0.95,
                        bounding_box={"x0": 0.05, "y0": 0.05, "x1": 0.95, "y1": 0.95, "normalized": True},
                        visual_asset_ref=page_render_ref,
                        parser_metadata={"filename": filename, "page_number": page_num, "vector_diagram": True},
                    )
                )

            # 4. Run OCR on scanned pages (when native text is missing/insufficient)
            if needs_ocr and page_render_bytes:
                ocr_res = await ocr_adapter.run(page_render_bytes, page_number=page_num)
                if ocr_res.text and not is_redundant_ocr_text(ocr_res.text, native_page_text):
                    ocr_pages_count += 1
                    # Group OCR regions cleanly into page evidence
                    if ocr_res.regions:
                        for r_idx, reg in enumerate(ocr_res.regions):
                            elements.append(
                                ExtractedElement(
                                    content=reg.text,
                                    page_number=page_num,
                                    element_id=f"p{page_num}_ocr_{r_idx + 1}",
                                    element_type="ocr_page",
                                    source_origin="ocr",
                                    confidence_score=reg.confidence,
                                    bounding_box=reg.bounding_box,
                                    visual_asset_ref=page_render_ref,
                                    parser_metadata={
                                        "filename": filename,
                                        "page_number": page_num,
                                        "ocr_engine": ocr_res.engine,
                                        "mean_confidence": ocr_res.mean_confidence,
                                    },
                                )
                            )
                    else:
                        elements.append(
                            ExtractedElement(
                                content=ocr_res.text,
                                page_number=page_num,
                                element_id=f"p{page_num}_ocr_full",
                                element_type="ocr_page",
                                source_origin="ocr",
                                confidence_score=ocr_res.mean_confidence,
                                bounding_box={"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0, "normalized": True},
                                visual_asset_ref=page_render_ref,
                                parser_metadata={
                                    "filename": filename,
                                    "page_number": page_num,
                                    "ocr_engine": ocr_res.engine,
                                },
                            )
                        )
                    # Store OCR text on page render asset
                    if visual_assets and visual_assets[-1].ref_id == page_render_ref:
                        visual_assets[-1].ocr_text = ocr_res.text

            # 5. Extract embedded raster images (figures, diagrams, charts) & OCR them
            seen_xrefs = set()
            for img_idx, img_info in enumerate(page_images):
                xref = img_info[0]
                if xref in seen_xrefs:
                    continue
                seen_xrefs.add(xref)
                try:
                    img_dict = doc.extract_image(xref)
                    raw_img = img_dict.get("image")
                    if not raw_img:
                        continue
                    with Image.open(io.BytesIO(raw_img)) as pil_img:
                        iw, ih = pil_img.size
                        if iw < 48 or ih < 48:
                            continue  # skip tiny icons/bullets
                        if pil_img.mode not in ("RGB", "RGBA", "L"):
                            pil_img = pil_img.convert("RGB")
                        out_buf = io.BytesIO()
                        pil_img.save(out_buf, format="PNG")
                        png_bytes = out_buf.getvalue()

                    rects = page.get_image_rects(xref) or []
                    if rects:
                        r0 = rects[0]
                        img_bbox = {
                            "x0": round(max(0.0, r0.x0 / pw), 4),
                            "y0": round(max(0.0, r0.y0 / ph), 4),
                            "x1": round(min(1.0, r0.x1 / pw), 4),
                            "y1": round(min(1.0, r0.y1 / ph), 4),
                            "normalized": True,
                        }
                    else:
                        img_bbox = {"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0, "normalized": True}

                    img_ocr = await ocr_adapter.run(png_bytes, page_number=page_num)
                    caption = _find_nearby_caption(native_page_text)
                    asset_type = _classify_visual_type(caption, img_ocr.text)
                    ref_id = f"page_{page_num}_img_{img_idx + 1}"
                    embedded_images_count += 1

                    visual_assets.append(
                        ExtractedVisualAsset(
                            ref_id=ref_id,
                            asset_type=asset_type,
                            data=png_bytes,
                            mime_type="image/png",
                            page_number=page_num,
                            width=iw,
                            height=ih,
                            bounding_box=img_bbox,
                            caption=caption,
                            ocr_text=img_ocr.text or None,
                            asset_metadata={"xref": xref, "ocr_confidence": img_ocr.mean_confidence},
                        )
                    )

                    # Index unique OCR text or figure caption so multimodal retrieval can find this image
                    fig_parts: List[str] = []
                    if caption:
                        fig_parts.append(f"Visual Figure/Diagram on Page {page_num}: {caption}")
                    else:
                        fig_parts.append(f"Visual Figure/Diagram on Page {page_num} ({asset_type})")
                    if img_ocr.text and not is_redundant_ocr_text(img_ocr.text, native_page_text):
                        fig_parts.append(f"Extracted figure labels/text: {img_ocr.text}")

                    elements.append(
                        ExtractedElement(
                            content="\n".join(fig_parts),
                            page_number=page_num,
                            element_id=f"p{page_num}_fig_{img_idx + 1}",
                            element_type=asset_type if asset_type in ("diagram", "chart", "figure") else "figure",
                            source_origin="ocr" if img_ocr.text else "native",
                            confidence_score=img_ocr.mean_confidence if img_ocr.text else 0.9,
                            bounding_box=img_bbox,
                            visual_asset_ref=ref_id,
                            parser_metadata={"filename": filename, "page_number": page_num, "xref": xref},
                        )
                    )
                except Exception as img_err:
                    logger.debug(f"Skipping embedded image xref={xref} on page {page_num}: {img_err}")
    finally:
        doc.close()

    chunks = build_evidence_chunks(elements)
    return ParsedDocumentResult(
        page_count=page_count,
        elements=elements,
        chunks=chunks,
        visual_assets=visual_assets,
        extraction_metadata={
            "parser": "pymupdf+rapidocr",
            "page_count": page_count,
            "native_pages": native_pages_count,
            "ocr_pages": ocr_pages_count,
            "embedded_images": embedded_images_count,
            "visual_assets_total": len(visual_assets),
        },
    )


async def parse_image(file_bytes: bytes, filename: str, mime_type: str) -> ParsedDocumentResult:
    """Parse standalone uploaded image (notes photo, diagram, screenshot, chart) via OCR."""
    with Image.open(io.BytesIO(file_bytes)) as img:
        width, height = img.size
        if img.mode not in ("RGB", "RGBA", "L"):
            img = img.convert("RGB")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        normalized_png = buf.getvalue()

    ref_id = "uploaded_image_1"
    ocr_res = await ocr_adapter.run(normalized_png, page_number=1)
    asset_type = _classify_visual_type(filename, ocr_res.text)
    if asset_type == "embedded_image":
        asset_type = "uploaded_image"

    visual_assets = [
        ExtractedVisualAsset(
            ref_id=ref_id,
            asset_type=asset_type,
            data=file_bytes,
            mime_type=mime_type or "image/png",
            page_number=1,
            width=width,
            height=height,
            bounding_box={"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0, "normalized": True},
            caption=filename,
            ocr_text=ocr_res.text or None,
            asset_metadata={"ocr_engine": ocr_res.engine, "mean_confidence": ocr_res.mean_confidence},
        )
    ]

    elements: List[ExtractedElement] = []
    if ocr_res.regions:
        for idx, reg in enumerate(ocr_res.regions):
            elements.append(
                ExtractedElement(
                    content=reg.text,
                    page_number=1,
                    element_id=f"img_ocr_{idx + 1}",
                    element_type="diagram" if asset_type == "diagram" else "image",
                    source_origin="ocr",
                    confidence_score=reg.confidence,
                    bounding_box=reg.bounding_box,
                    visual_asset_ref=ref_id,
                    parser_metadata={"filename": filename, "ocr_engine": ocr_res.engine},
                )
            )
    else:
        elements.append(
            ExtractedElement(
                content=ocr_res.text or f"Uploaded visual image: {filename}",
                page_number=1,
                element_id="img_1",
                element_type="image",
                source_origin="ocr" if ocr_res.text else "native",
                confidence_score=ocr_res.mean_confidence if ocr_res.text else None,
                bounding_box={"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0, "normalized": True},
                visual_asset_ref=ref_id,
                parser_metadata={"filename": filename},
            )
        )

    chunks = build_evidence_chunks(elements)
    return ParsedDocumentResult(
        page_count=1,
        elements=elements,
        chunks=chunks,
        visual_assets=visual_assets,
        extraction_metadata={
            "parser": "pillow+rapidocr",
            "width": width,
            "height": height,
            "ocr_regions": len(ocr_res.regions),
        },
    )


async def parse_docx(file_bytes: bytes, filename: str) -> ParsedDocumentResult:
    """Parse DOCX paragraphs, tables, and embedded images."""
    doc = DocxDocument(io.BytesIO(file_bytes))
    elements: List[ExtractedElement] = []
    visual_assets: List[ExtractedVisualAsset] = []

    for idx, para in enumerate(doc.paragraphs):
        text = (para.text or "").strip()
        if not text:
            continue
        style_name = (para.style.name if para.style else "") or ""
        el_type = "heading" if style_name.lower().startswith("heading") else "text_block"
        elements.append(
            ExtractedElement(
                content=text,
                page_number=1,
                element_id=f"docx_p_{idx + 1}",
                element_type=el_type,
                source_origin="native",
                confidence_score=1.0,
                parser_metadata={"filename": filename, "style": style_name},
            )
        )

    for t_idx, table in enumerate(doc.tables):
        rows = [[cell.text for cell in row.cells] for row in table.rows]
        md = _format_table_markdown(rows)
        if md:
            elements.append(
                ExtractedElement(
                    content=f"Table {t_idx + 1}:\n{md}",
                    page_number=1,
                    element_id=f"docx_tbl_{t_idx + 1}",
                    element_type="table",
                    source_origin="native",
                    confidence_score=1.0,
                    parser_metadata={"filename": filename, "is_table": True},
                )
            )

    # Extract embedded images from DOCX package parts
    img_counter = 0
    for rel in doc.part.rels.values():
        if "image" not in rel.reltype:
            continue
        try:
            part = rel.target_part
            raw_img = part.blob
            with Image.open(io.BytesIO(raw_img)) as pil_img:
                iw, ih = pil_img.size
                if iw < 48 or ih < 48:
                    continue
                if pil_img.mode not in ("RGB", "RGBA", "L"):
                    pil_img = pil_img.convert("RGB")
                buf = io.BytesIO()
                pil_img.save(buf, format="PNG")
                png_bytes = buf.getvalue()
            img_counter += 1
            ref_id = f"docx_img_{img_counter}"
            ocr_res = await ocr_adapter.run(png_bytes)
            asset_type = _classify_visual_type(None, ocr_res.text)
            visual_assets.append(
                ExtractedVisualAsset(
                    ref_id=ref_id,
                    asset_type=asset_type,
                    data=png_bytes,
                    mime_type="image/png",
                    page_number=1,
                    width=iw,
                    height=ih,
                    ocr_text=ocr_res.text or None,
                )
            )
            elements.append(
                ExtractedElement(
                    content=f"Embedded Visual #{img_counter} in {filename}"
                    + (f":\n{ocr_res.text}" if ocr_res.text else ""),
                    page_number=1,
                    element_id=ref_id,
                    element_type="figure",
                    source_origin="ocr" if ocr_res.text else "native",
                    confidence_score=ocr_res.mean_confidence if ocr_res.text else 0.9,
                    visual_asset_ref=ref_id,
                    parser_metadata={"filename": filename},
                )
            )
        except Exception as exc:
            logger.debug(f"DOCX embedded image skipped: {exc}")

    chunks = build_evidence_chunks(elements)
    return ParsedDocumentResult(
        page_count=1,
        elements=elements,
        chunks=chunks,
        visual_assets=visual_assets,
        extraction_metadata={"parser": "python-docx+rapidocr", "embedded_images": img_counter},
    )


async def parse_pptx(file_bytes: bytes, filename: str) -> ParsedDocumentResult:
    """Parse PPTX slides, speaker notes, tables, and embedded slide images."""
    prs = Presentation(io.BytesIO(file_bytes))
    sw = float(prs.slide_width or 1)
    sh = float(prs.slide_height or 1)
    elements: List[ExtractedElement] = []
    visual_assets: List[ExtractedVisualAsset] = []

    slide_count = len(prs.slides)
    for s_idx, slide in enumerate(prs.slides):
        slide_num = s_idx + 1
        slide_texts: List[str] = []

        for sh_idx, shape in enumerate(slide.shapes):
            bbox = {
                "x0": round(max(0.0, float(shape.left) / sw), 4),
                "y0": round(max(0.0, float(shape.top) / sh), 4),
                "x1": round(min(1.0, float(shape.left + shape.width) / sw), 4),
                "y1": round(min(1.0, float(shape.top + shape.height) / sh), 4),
                "normalized": True,
            }
            if shape.has_text_frame:
                txt = (shape.text_frame.text or "").strip()
                if txt:
                    slide_texts.append(txt)
                    elements.append(
                        ExtractedElement(
                            content=txt,
                            slide_number=slide_num,
                            element_id=f"s{slide_num}_txt_{sh_idx + 1}",
                            element_type="text_block",
                            source_origin="native",
                            confidence_score=1.0,
                            bounding_box=bbox,
                            parser_metadata={"filename": filename, "slide_number": slide_num},
                        )
                    )
            if shape.has_table:
                rows = [[cell.text for cell in row.cells] for row in shape.table.rows]
                md = _format_table_markdown(rows)
                if md:
                    elements.append(
                        ExtractedElement(
                            content=f"Table on Slide {slide_num}:\n{md}",
                            slide_number=slide_num,
                            element_id=f"s{slide_num}_tbl_{sh_idx + 1}",
                            element_type="table",
                            source_origin="native",
                            confidence_score=1.0,
                            bounding_box=bbox,
                            parser_metadata={"filename": filename, "slide_number": slide_num, "is_table": True},
                        )
                    )
            if hasattr(shape, "image"):
                try:
                    raw_img = shape.image.blob
                    with Image.open(io.BytesIO(raw_img)) as pil_img:
                        iw, ih = pil_img.size
                        if iw < 48 or ih < 48:
                            continue
                        if pil_img.mode not in ("RGB", "RGBA", "L"):
                            pil_img = pil_img.convert("RGB")
                        buf = io.BytesIO()
                        pil_img.save(buf, format="PNG")
                        png_bytes = buf.getvalue()
                    ref_id = f"slide_{slide_num}_img_{sh_idx + 1}"
                    ocr_res = await ocr_adapter.run(png_bytes, page_number=slide_num)
                    asset_type = _classify_visual_type(" ".join(slide_texts), ocr_res.text)
                    visual_assets.append(
                        ExtractedVisualAsset(
                            ref_id=ref_id,
                            asset_type=asset_type,
                            data=png_bytes,
                            mime_type="image/png",
                            slide_number=slide_num,
                            width=iw,
                            height=ih,
                            bounding_box=bbox,
                            caption=" ".join(slide_texts[:1]) if slide_texts else None,
                            ocr_text=ocr_res.text or None,
                        )
                    )
                    elements.append(
                        ExtractedElement(
                            content=f"Slide {slide_num} Visual ({asset_type})"
                            + (f": {ocr_res.text}" if ocr_res.text else ""),
                            slide_number=slide_num,
                            element_id=ref_id,
                            element_type="figure",
                            source_origin="ocr" if ocr_res.text else "native",
                            confidence_score=ocr_res.mean_confidence if ocr_res.text else 0.9,
                            bounding_box=bbox,
                            visual_asset_ref=ref_id,
                            parser_metadata={"filename": filename, "slide_number": slide_num},
                        )
                    )
                except Exception as img_err:
                    logger.debug(f"PPTX slide {slide_num} image skipped: {img_err}")

        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = (slide.notes_slide.notes_text_frame.text or "").strip()
            if notes:
                elements.append(
                    ExtractedElement(
                        content=f"Slide {slide_num} Speaker Notes: {notes}",
                        slide_number=slide_num,
                        element_id=f"s{slide_num}_notes",
                        element_type="text_block",
                        source_origin="native",
                        confidence_score=1.0,
                        parser_metadata={"filename": filename, "slide_number": slide_num, "is_notes": True},
                    )
                )

    chunks = build_evidence_chunks(elements)
    return ParsedDocumentResult(
        page_count=slide_count,
        elements=elements,
        chunks=chunks,
        visual_assets=visual_assets,
        extraction_metadata={"parser": "python-pptx+rapidocr", "slide_count": slide_count},
    )


async def parse_txt(file_bytes: bytes, filename: str) -> ParsedDocumentResult:
    """Parse plain text or markdown document."""
    try:
        text = file_bytes.decode("utf-8")
    except UnicodeDecodeError:
        text = file_bytes.decode("latin-1", errors="replace")

    paragraphs = [p.strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    elements = [
        ExtractedElement(
            content=p,
            page_number=1,
            element_id=f"txt_p_{idx + 1}",
            element_type="text_block",
            source_origin="native",
            confidence_score=1.0,
            parser_metadata={"filename": filename},
        )
        for idx, p in enumerate(paragraphs)
    ]
    chunks = build_evidence_chunks(elements)
    return ParsedDocumentResult(
        page_count=1,
        elements=elements,
        chunks=chunks,
        visual_assets=[],
        extraction_metadata={"parser": "utf8_text"},
    )


async def parse_document_bytes(
    file_bytes: bytes,
    filename: str,
    file_type: str,
    mime_type: str,
) -> ParsedDocumentResult:
    """Dispatch document bytes to the appropriate multimodal parser."""
    ft = file_type.lower().lstrip(".")
    if ft == "pdf":
        return await parse_pdf(file_bytes, filename)
    if ft in ("png", "jpg", "jpeg", "webp"):
        return await parse_image(file_bytes, filename, mime_type)
    if ft in ("docx", "doc"):
        return await parse_docx(file_bytes, filename)
    if ft in ("pptx", "ppt"):
        return await parse_pptx(file_bytes, filename)
    if ft in ("txt", "md"):
        return await parse_txt(file_bytes, filename)
    raise ValueError(f"Unsupported file type: {file_type}")

