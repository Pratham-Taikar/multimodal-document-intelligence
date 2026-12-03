"""Async multi-provider AI cascade supporting text synthesis and multimodal vision."""

import asyncio
import base64
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence

import httpx

from app.core.config import settings
from app.core.logging import logger


GEMINI_MODEL_CASCADE: tuple[str, ...] = (
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.1-pro-preview",
)
GROQ_MODEL_CASCADE: tuple[str, ...] = (
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
)
_DEPRECATED_GROQ_MODELS = {
    "llama-3.1-8b-instant",
    "llama-3.3-70b-versatile",
    "gemma2-9b-it",
}


def _is_retired_gemini_model(model: Optional[str]) -> bool:
    if not model:
        return True
    cleaned = str(model).strip().removeprefix("models/")
    if not cleaned:
        return True
    return (
        any(ver in cleaned for ver in ("1.0", "1.5", "2.0", "2.5"))
        or cleaned == "gemini-3.6-flash"
    )


def _build_gemini_models(primary_model: Optional[str] = None) -> List[str]:
    models: List[str] = []
    if primary_model:
        cleaned = str(primary_model).strip().removeprefix("models/")
        if cleaned and not _is_retired_gemini_model(cleaned):
            models.append(cleaned)
    for candidate in GEMINI_MODEL_CASCADE:
        if candidate not in models:
            models.append(candidate)
    return models


def _build_groq_models(
    primary_model: Optional[str] = None,
    vision_model: Optional[str] = None,
    *,
    has_images: bool = False,
) -> List[str]:
    models: List[str] = []
    if has_images and vision_model:
        v_clean = str(vision_model).strip()
        if v_clean and v_clean not in _DEPRECATED_GROQ_MODELS:
            models.append(v_clean)
    if primary_model:
        p_clean = str(primary_model).strip()
        if p_clean and p_clean not in _DEPRECATED_GROQ_MODELS and p_clean not in models:
            models.append(p_clean)
    for candidate in GROQ_MODEL_CASCADE:
        if candidate not in models:
            models.append(candidate)
    return models


def _extract_http_error_detail(resp: httpx.Response) -> tuple[Optional[int], str, str]:
    status = resp.status_code
    code = ""
    message = ""
    try:
        body = resp.json()
        err = body.get("error", body) if isinstance(body, dict) else {}
        if isinstance(err, dict):
            code = str(err.get("code") or err.get("status") or err.get("type") or "")
            message = str(err.get("message") or "")
        elif isinstance(err, str):
            message = err
    except Exception:
        try:
            message = (resp.text or "")[:240]
        except Exception:
            message = ""
    return status, code, message.strip()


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
                    gemini_models = _build_gemini_models(primary_model)
                    key_cursor = 0

                    for model in gemini_models:
                        if time.monotonic() >= deadline:
                            break
                        for offset in range(len(gemini_keys)):
                            idx = (key_cursor + offset) % len(gemini_keys)
                            key = gemini_keys[idx]
                            try:
                                text = await self._call_gemini(
                                    client, key, model, prompt, images=images, max_retries=0
                                )
                                if text:
                                    return AIResponse(text=text, provider="gemini", model=model)
                            except httpx.HTTPStatusError as exc:
                                status = exc.response.status_code if exc.response is not None else None
                                _, up_code, up_msg = (
                                    _extract_http_error_detail(exc.response)
                                    if exc.response is not None
                                    else (None, "", "")
                                )
                                errors.append(f"gemini[{model}|key#{idx+1}]: HTTP {status}")
                                logger.warning(
                                    f"Gemini {model} key#{idx+1} failed (HTTP {status}, code={up_code or 'n/a'}): {up_msg[:180]}"
                                )
                                key_cursor = (idx + 1) % len(gemini_keys)
                                if status == 404 or status == 400:
                                    break
                            except Exception as exc:
                                errors.append(f"gemini[{model}|key#{idx+1}]: {type(exc).__name__}")
                                logger.warning(f"Gemini {model} key#{idx+1} failed: {type(exc).__name__}")
                                key_cursor = (idx + 1) % len(gemini_keys)

                elif provider == "groq":
                    if not groq_keys:
                        continue
                    models_to_try = _build_groq_models(
                        settings.GROQ_MODEL,
                        settings.GROQ_VISION_MODEL,
                        has_images=has_images,
                    )
                    key_cursor = 0
                    for model in models_to_try:
                        if time.monotonic() >= deadline:
                            break
                        use_images = images if (has_images and "vision" in model.lower()) else None
                        for offset in range(len(groq_keys)):
                            idx = (key_cursor + offset) % len(groq_keys)
                            key = groq_keys[idx]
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
                            except httpx.HTTPStatusError as exc:
                                status = exc.response.status_code if exc.response is not None else None
                                _, up_code, up_msg = (
                                    _extract_http_error_detail(exc.response)
                                    if exc.response is not None
                                    else (None, "", "")
                                )
                                errors.append(f"groq[{model}]: HTTP {status}")
                                logger.warning(
                                    f"Groq {model} key#{idx+1} failed (HTTP {status}, code={up_code or 'n/a'}): {up_msg[:180]}"
                                )
                                key_cursor = (idx + 1) % len(groq_keys)
                                if status in (400, 404):
                                    break
                            except Exception as exc:
                                errors.append(f"groq[{model}]: {type(exc).__name__}")
                                logger.warning(f"Groq {model} failed: {type(exc).__name__}")
                                key_cursor = (idx + 1) % len(groq_keys)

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
        if resp.status_code >= 400:
            status, up_code, up_msg = _extract_http_error_detail(resp)
            logger.warning(f"OpenAI-compat {model} returned HTTP {status} (code={up_code or 'n/a'}): {up_msg[:180]}")
        resp.raise_for_status()
        data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            return ""
        return str(choices[0].get("message", {}).get("content", "")).strip()


ai_cascade = AICascadeService()

