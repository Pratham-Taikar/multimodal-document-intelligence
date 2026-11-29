"""Local filesystem storage adapter for uploaded documents and derived visual assets."""

import hashlib
import re
import uuid
from pathlib import Path
from typing import Optional

import aiofiles

from app.core.config import settings
from app.core.exceptions import ValidationAppError


_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_filename(filename: str) -> str:
    """Sanitize a filename to prevent directory traversal or illegal characters."""
    base = Path(filename or "document.bin").name
    cleaned = _SAFE_FILENAME_RE.sub("_", base).strip("._")
    return cleaned or "document.bin"


class LocalStorageAdapter:
    """Persists raw document bytes and extracted visual assets under a controlled storage root."""

    def __init__(self, root_dir: Optional[Path] = None) -> None:
        self.root_dir = (root_dir or settings.storage_root_path).resolve()
        self.root_dir.mkdir(parents=True, exist_ok=True)

    def _resolve_key(self, storage_key: str) -> Path:
        if not storage_key or storage_key.startswith("/") or "\\" in storage_key and ".." in storage_key:
            raise ValidationAppError("Invalid storage key")
        normalized = storage_key.replace("\\", "/").lstrip("/")
        target = (self.root_dir / normalized).resolve()
        if target != self.root_dir and self.root_dir not in target.parents:
            raise ValidationAppError("Storage key escapes root directory")
        return target

    @staticmethod
    def compute_sha256(data: bytes) -> str:
        return hashlib.sha256(data).hexdigest()

    async def save_document_bytes(
        self,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        version_number: int,
        filename: str,
        data: bytes,
    ) -> tuple[str, str]:
        safe_name = sanitize_filename(filename)
        storage_key = f"documents/{user_id}/{document_id}/v{version_number}/{safe_name}"
        target = self._resolve_key(storage_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        async with aiofiles.open(target, "wb") as f:
            await f.write(data)
        return storage_key, self.compute_sha256(data)

    async def save_visual_asset_bytes(
        self,
        user_id: uuid.UUID,
        document_id: uuid.UUID,
        version_number: int,
        asset_filename: str,
        data: bytes,
    ) -> tuple[str, str]:
        safe_name = sanitize_filename(asset_filename)
        storage_key = f"assets/{user_id}/{document_id}/v{version_number}/{safe_name}"
        target = self._resolve_key(storage_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        async with aiofiles.open(target, "wb") as f:
            await f.write(data)
        return storage_key, self.compute_sha256(data)

    async def read_bytes(self, storage_key: str) -> bytes:
        target = self._resolve_key(storage_key)
        if not target.exists() or not target.is_file():
            raise FileNotFoundError(f"Stored asset not found for key: {storage_key}")
        async with aiofiles.open(target, "rb") as f:
            return await f.read()

    def exists(self, storage_key: str) -> bool:
        try:
            target = self._resolve_key(storage_key)
            return target.exists() and target.is_file()
        except ValidationAppError:
            return False

    async def delete_key(self, storage_key: str) -> None:
        try:
            target = self._resolve_key(storage_key)
            if target.exists() and target.is_file():
                target.unlink()
        except ValidationAppError:
            pass


storage_adapter = LocalStorageAdapter()

