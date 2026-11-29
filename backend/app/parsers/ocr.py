"""Lightweight CPU-friendly OCR adapter built on RapidOCR (ONNX Runtime)."""

import asyncio
import io
import threading
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from PIL import Image

from app.core.logging import logger
from app.core.sanitizer import sanitize_text


@dataclass
class OCRTextRegion:
    """Single recognized OCR text region with normalized bounding box."""
    text: str
    confidence: float
    bounding_box: Dict[str, Any]


@dataclass
class OCRResult:
    """Structured output returned by the OCR adapter."""
    text: str
    regions: List[OCRTextRegion] = field(default_factory=list)
    mean_confidence: float = 0.0
    engine: str = "rapidocr_onnxruntime"
    width: int = 0
    height: int = 0
    error: Optional[str] = None


class RapidOCRAdapter:
    """Thread-safe lazy singleton wrapper around RapidOCR for CPU OCR execution."""

    def __init__(self) -> None:
        self._engine: Optional[Any] = None
        self._lock = threading.Lock()

    def _get_engine(self) -> Any:
        if self._engine is None:
            with self._lock:
                if self._engine is None:
                    from rapidocr_onnxruntime import RapidOCR

                    self._engine = RapidOCR()
        return self._engine

    def run_sync(self, image_bytes: bytes, page_number: Optional[int] = None) -> OCRResult:
        """Execute OCR synchronously on raw image bytes."""
        try:
            with Image.open(io.BytesIO(image_bytes)) as img:
                width, height = img.size
                if img.mode not in ("RGB", "L"):
                    img = img.convert("RGB")
                buf = io.BytesIO()
                img.save(buf, format="PNG")
                png_bytes = buf.getvalue()
        except Exception as exc:
            logger.warning(f"OCR image decode failed: {exc}")
            return OCRResult(text="", error=f"Image decode error: {exc}")

        try:
            engine = self._get_engine()
            raw_results, _ = engine(png_bytes)
        except Exception as exc:
            logger.warning(f"RapidOCR execution error: {exc}")
            return OCRResult(text="", width=width, height=height, error=str(exc))

        if not raw_results:
            return OCRResult(text="", width=width, height=height)

        regions: List[OCRTextRegion] = []
        lines: List[str] = []
        confidences: List[float] = []

        for item in raw_results:
            if not item or len(item) < 3:
                continue
            polygon, text, conf_raw = item[0], sanitize_text(str(item[1] or "").strip()), item[2]
            if not text:
                continue
            try:
                conf = float(conf_raw)
            except (TypeError, ValueError):
                conf = 0.0

            xs = [float(pt[0]) for pt in polygon] if polygon else [0.0]
            ys = [float(pt[1]) for pt in polygon] if polygon else [0.0]
            x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)

            bbox = {
                "x0": round(x0 / width, 4) if width else 0.0,
                "y0": round(y0 / height, 4) if height else 0.0,
                "x1": round(x1 / width, 4) if width else 1.0,
                "y1": round(y1 / height, 4) if height else 1.0,
                "pixel_box": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
                "page_width": width,
                "page_height": height,
                "normalized": True,
            }
            if page_number is not None:
                bbox["page_number"] = page_number

            regions.append(OCRTextRegion(text=text, confidence=conf, bounding_box=bbox))
            lines.append(text)
            confidences.append(conf)

        mean_conf = round(sum(confidences) / len(confidences), 4) if confidences else 0.0
        return OCRResult(
            text="\n".join(lines),
            regions=regions,
            mean_confidence=mean_conf,
            width=width,
            height=height,
        )

    async def run(self, image_bytes: bytes, page_number: Optional[int] = None) -> OCRResult:
        """Run CPU OCR on a worker thread without blocking the async event loop."""
        return await asyncio.to_thread(self.run_sync, image_bytes, page_number)


ocr_adapter = RapidOCRAdapter()

