"""Async multi-provider AI cascade supporting text synthesis and multimodal vision."""

import asyncio
import base64
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence

import httpx

from app.core.config import settings
from app.core.logging import logger


@dataclass
class AIResponse:
    """Result from an AI provider invocation."""
    text: str
    provider: str
    model: str


def _split_keys(*raw_values: Optional[str]) -> List[str]:
    keys: List[str] = []
    for raw in raw_values:
        if not raw:
            continue
        for part in str(raw).replace(";", ",").replace("\n", ",").split(","):
            k = part.strip()
            if k and k not in keys:
                keys.append(k)
    return keys


class AICascadeService:
    """Routes text and multimodal vision requests across Gemini, Groq, OpenRouter, and Ollama."""

    def _provider_order(self) -> List[str]:
        valid = {"gemini", "groq", "openrouter", "ollama"}
        configured = [
            p.strip().lower()
            for p in settings.AI_PROVIDER_ORDER.split(",")
            if p.strip().lower() in valid
        ]
        return configured or ["gemini", "groq", "openrouter", "ollama"]

    async def generate(
        self,
        prompt: str,
        *,
        images: Optional[Sequence[Dict[str, Any]]] = None,
        gemini_api_key: Optional[str] = None,
        groq_api_key: Optional[str] = None,
        timeout_seconds: float = 45.0,
    ) -> AIResponse:
        """
        Execute an AI completion across configured providers.
        When `images` are provided ([{'mime_type': 'image/png', 'data': bytes}, ...]),
        prioritizes vision-capable providers (Gemini Vision -> Groq Vision) and falls back
        gracefully to text-grounded synthesis if vision providers are unavailable.
        """
        errors: List[str] = []
        has_images = bool(images)

        gemini_keys = _split_keys(gemini_api_key, settings.GEMINI_API_KEYS, settings.GEMINI_API_KEY)
        groq_keys = _split_keys(groq_api_key, settings.GROQ_API_KEYS, settings.GROQ_API_KEY)
        openrouter_keys = _split_keys(settings.OPENROUTER_API_KEY)

        import time

        order = self._provider_order()
        per_attempt_timeout = min(float(timeout_seconds), 20.0)
        deadline = time.monotonic() + max(float(timeout_seconds), per_attempt_timeout)

        async with httpx.AsyncClient(timeout=per_attempt_timeout) as client:
            for provider in order:
                if time.monotonic() >= deadline:
                    break
                if provider == "gemini":
                    if not gemini_keys:
                        continue
                    primary_model = settings.GEMINI_VISION_MODEL if has_images else settings.GEMINI_MODEL
                    gemini_models: List[str] = []
                    for candidate in (
                        "gemini-3.1-flash-lite",
                        "gemini-3-flash-preview",
                        primary_model,
                        "gemini-flash-latest",
                        "gemini-2.5-flash",
                    ):
                        if candidate and candidate not in gemini_models:
                            gemini_models.append(candidate)

                    for m_idx, model in enumerate(gemini_models):
                        if time.monotonic() >= deadline:
                            break
                        retries = 1 if m_idx == 0 and settings.AI_MAX_RETRIES > 0 else 0
                        for idx, key in enumerate(gemini_keys):
                            try:
                                text = await self._call_gemini(
                                    client, key, model, prompt, images=images, max_retries=retries
                                )
                                if text:
                                    return AIResponse(text=text, provider="gemini", model=model)
                            except Exception as exc:
                                errors.append(f"gemini[{model}|key#{idx+1}]: {type(exc).__name__}")
                                logger.warning(f"Gemini {model} key#{idx+1} failed: {type(exc).__name__}")

                elif provider == "groq":
                    if not groq_keys:
                        continue
                    # If images are provided, try Groq vision model first, then healthy text fallbacks
                    raw_models = (
                        [
                            settings.GROQ_VISION_MODEL,
                            settings.GROQ_MODEL,
                            "llama-3.3-70b-versatile",
                            "openai/gpt-oss-120b",
                            "openai/gpt-oss-20b",
                            "qwen/qwen3.8-27b",
                        ]
                        if has_images
                        else [
                            settings.GROQ_MODEL,
                            "llama-3.3-70b-versatile",
                            "openai/gpt-oss-120b",
                            "openai/gpt-oss-20b",
                            "qwen/qwen3.8-27b",
                        ]
                    )
                    models_to_try: List[str] = []
                    for m in raw_models:
                        if m and m not in models_to_try:
                            models_to_try.append(m)
                    for model in models_to_try:
                        if time.monotonic() >= deadline:
                            break
                        use_images = images if (has_images and "vision" in model.lower()) else None
                        for idx, key in enumerate(groq_keys):
                            try:
                                text = await self._call_openai_compat(
                                    client,
                                    "https://api.groq.com/openai/v1/chat/completions",
                                    key,
                                    model,
                                    prompt,
                                    images=use_images,
                                )
                                if text:
                                    return AIResponse(text=text, provider="groq", model=model)
                            except Exception as exc:
                                errors.append(f"groq[{model}]: {type(exc).__name__}")
                                logger.warning(f"Groq {model} failed: {type(exc).__name__}")

                elif provider == "openrouter":
                    if not openrouter_keys:
                        continue
                    models = [settings.OPENROUTER_MODEL] + [
                        m.strip() for m in settings.OPENROUTER_FALLBACK_MODELS.split(",") if m.strip()
                    ]
                    for model in models:
                        try:
                            text = await self._call_openai_compat(
                                client,
                                f"{settings.OPENROUTER_BASE_URL.rstrip('/')}/chat/completions",
                                openrouter_keys[0],
                                model,
                                prompt,
                                images=None,
                            )
                            if text:
                                return AIResponse(text=text, provider="openrouter", model=model)
                        except Exception as exc:
                            errors.append(f"openrouter[{model}]: {type(exc).__name__}")

                elif provider == "ollama":
                    try:
                        text = await self._call_openai_compat(
                            client,
                            f"{settings.OLLAMA_BASE_URL.rstrip('/')}/chat/completions",
                            None,
                            settings.OLLAMA_MODEL,
                            prompt,
                            images=None,
                        )
                        if text:
                            return AIResponse(text=text, provider="ollama", model=settings.OLLAMA_MODEL)
                    except Exception as exc:
                        errors.append(f"ollama: {type(exc).__name__}")

        raise RuntimeError(
            "All configured AI providers failed or are unconfigured"
            + (f" ({'; '.join(errors)})" if errors else "")
        )

    async def _call_gemini(
        self,
        client: httpx.AsyncClient,
        api_key: str,
        model: str,
        prompt: str,
        images: Optional[Sequence[Dict[str, Any]]] = None,
        max_retries: Optional[int] = None,
    ) -> str:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        parts: List[Dict[str, Any]] = [{"text": prompt}]
        if images:
            for img in images:
                b64 = base64.b64encode(img["data"]).decode("ascii")
                parts.append(
                    {
                        "inline_data": {
                            "mime_type": img.get("mime_type", "image/png"),
                            "data": b64,
                        }
                    }
                )
        payload = {"contents": [{"parts": parts}]}
        headers = {"Content-Type": "application/json", "x-goog-api-key": api_key}
        retries = settings.AI_MAX_RETRIES if max_retries is None else max_retries
        for attempt in range(retries + 1):
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code in (429, 500, 502, 503) and attempt < retries:
                await asyncio.sleep((settings.AI_RETRY_BASE_DELAY_MS / 1000.0) * (attempt + 1))
                continue
            resp.raise_for_status()
            data = resp.json()
            candidates = data.get("candidates") or []
            if not candidates:
                return ""
            resp_parts = candidates[0].get("content", {}).get("parts", [])
            return "".join(p.get("text", "") for p in resp_parts).strip()
        return ""

    async def _call_openai_compat(
        self,
        client: httpx.AsyncClient,
        url: str,
        api_key: Optional[str],
        model: str,
        prompt: str,
        images: Optional[Sequence[Dict[str, Any]]] = None,
    ) -> str:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        if images:
            content: Any = [{"type": "text", "text": prompt}]
            for img in images:
                b64 = base64.b64encode(img["data"]).decode("ascii")
                mime = img.get("mime_type", "image/png")
                content.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
        else:
            content = prompt

        payload = {
            "model": model,
            "messages": [{"role": "user", "content": content}],
            "temperature": 0.2,
        }
        resp = await client.post(url, headers=headers, json=payload)
        resp.raise_for_status()
        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            return ""
        return str(choices[0].get("message", {}).get("content", "")).strip()


ai_cascade = AICascadeService()

