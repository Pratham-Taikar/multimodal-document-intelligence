"""Data sanitization utilities for safe PostgreSQL UTF-8 persistence."""

from typing import Any, Optional


def sanitize_null_bytes(val: Any) -> Any:
    """
    Recursively remove null bytes (\x00 / \u0000) from strings, dicts, lists, and tuples
    to prevent asyncpg / PostgreSQL CharacterNotInRepertoireError.
    Preserves all valid Unicode characters and structural types.
    """
    if val is None:
        return None
    if isinstance(val, str):
        if "\x00" in val or "\u0000" in val:
            return val.replace("\x00", "").replace("\u0000", "")
        return val
    if isinstance(val, dict):
        return {
            sanitize_null_bytes(k): sanitize_null_bytes(v)
            for k, v in val.items()
        }
    if isinstance(val, list):
        return [sanitize_null_bytes(item) for item in val]
    if isinstance(val, tuple):
        return tuple(sanitize_null_bytes(item) for item in val)
    return val


def sanitize_text(text: Optional[str]) -> str:
    """Ensure a safe string without null bytes."""
    if not text:
        return ""
    if "\x00" in text or "\u0000" in text:
        return text.replace("\x00", "").replace("\u0000", "")
    return text

