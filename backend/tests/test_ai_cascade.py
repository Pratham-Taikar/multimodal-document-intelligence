"""Unit tests for AICascadeService Gemini 3.x and Groq free-tier model failover."""

import httpx
import pytest

from app.core.config import settings
from app.services.ai_cascade import (
    GEMINI_MODEL_CASCADE,
    GROQ_MODEL_CASCADE,
    _build_gemini_models,
    _build_groq_models,
    ai_cascade,
)


def test_gemini_cascade_ignores_retired_models_and_honors_valid_override():
    assert _build_gemini_models("gemini-1.5-flash") == list(GEMINI_MODEL_CASCADE)
    assert _build_gemini_models("gemini-2.5-flash") == list(GEMINI_MODEL_CASCADE)
    assert _build_gemini_models("gemini-3-flash-preview") == [
        "gemini-3-flash-preview",
        *GEMINI_MODEL_CASCADE,
    ]


def test_groq_cascade_strips_deprecated_models_and_honors_valid_override():
    assert _build_groq_models("llama-3.1-8b-instant") == list(GROQ_MODEL_CASCADE)
    assert _build_groq_models("llama-3.3-70b-versatile") == list(GROQ_MODEL_CASCADE)
    assert _build_groq_models("openai/gpt-oss-20b") == [
        "openai/gpt-oss-20b",
        "openai/gpt-oss-120b",
        "qwen/qwen3.8-27b",
    ]


@pytest.mark.asyncio
async def test_gemini_3x_failover_sequence_uses_header_auth(monkeypatch):
    monkeypatch.setattr(settings, "AI_PROVIDER_ORDER", "gemini")
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "test-gem-key-1")
    monkeypatch.setattr(settings, "GEMINI_API_KEYS", "")
    monkeypatch.setattr(settings, "GEMINI_MODEL", "gemini-3.8-flash")
    monkeypatch.setattr(settings, "AI_MAX_RETRIES", 2)

    attempted_models = []

    async def fake_post(self, url, headers=None, json=None, **kwargs):
        assert "key=" not in url
        assert headers["x-goog-api-key"] == "test-gem-key-1"
        model = url.split("/models/")[1].split(":generateContent")[0]
        attempted_models.append(model)
        req = httpx.Request("POST", url)
        if model == "gemini-3.8-flash":
            return httpx.Response(429, json={"error": {"message": "Quota exceeded"}}, request=req)
        if model == "gemini-3.5-flash-lite":
            return httpx.Response(503, json={"error": {"message": "Overloaded"}}, request=req)
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": "ok from 3.1-flash-lite"}]}}]},
            request=req,
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    res = await ai_cascade.generate("Hello Gemini")
    assert res.provider == "gemini"
    assert res.model == "gemini-3.1-flash-lite"
    assert res.text == "ok from 3.1-flash-lite"
    assert attempted_models == [
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
    ]


@pytest.mark.asyncio
async def test_groq_free_tier_failover_on_400_and_404(monkeypatch):
    monkeypatch.setattr(settings, "AI_PROVIDER_ORDER", "groq")
    monkeypatch.setattr(settings, "GROQ_API_KEY", "gsk-test-key")
    monkeypatch.setattr(settings, "GROQ_API_KEYS", "")
    monkeypatch.setattr(settings, "GROQ_MODEL", "openai/gpt-oss-120b")

    attempted_models = []

    async def fake_post(self, url, headers=None, json=None, **kwargs):
        model = json["model"]
        attempted_models.append(model)
        req = httpx.Request("POST", url)
        if model == "openai/gpt-oss-120b":
            return httpx.Response(
                400,
                json={"error": {"message": "unsupported model param", "code": "invalid_request_error"}},
                request=req,
            )
        return httpx.Response(
            200,
            json={"model": model, "choices": [{"message": {"content": "ok from gpt-oss-20b"}}]},
            request=req,
        )

    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    res = await ai_cascade.generate("Hello Groq")
    assert res.provider == "groq"
    assert res.model == "openai/gpt-oss-20b"
    assert res.text == "ok from gpt-oss-20b"
    assert attempted_models == ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]

