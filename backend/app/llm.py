"""Optional LLM provider. The demo is fully deterministic without credentials; when a key
is configured, free-form replies that match no intent or workflow are phrased by the model
under the vertical's safety instructions. Workflow actions never depend on the model."""

import logging

import httpx

from .config import get_settings

log = logging.getLogger(__name__)


def provider() -> str:
    s = get_settings()
    choice = s.llm_provider.lower()
    if choice in {"none", "deterministic", "off"}:
        return "deterministic"
    if choice in {"auto", "openai"} and s.openai_api_key:
        return "openai"
    if choice in {"auto", "anthropic"} and s.anthropic_api_key:
        return "anthropic"
    return "deterministic"


def generate(system: str, history: list[dict[str, str]], timeout: float = 12.0) -> str | None:
    s = get_settings()
    mode = provider()
    try:
        if mode == "openai":
            resp = httpx.post(
                f"{s.openai_base_url.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {s.openai_api_key}"},
                json={"model": s.openai_model, "temperature": 0.3, "max_tokens": 220, "messages": [{"role": "system", "content": system}, *history]},
                timeout=timeout,
            )
            resp.raise_for_status()
            return resp.json()["choices"][0]["message"]["content"].strip()
        if mode == "anthropic":
            resp = httpx.post(
                "https://api.anthropic.com/v1/messages",
                headers={"x-api-key": s.anthropic_api_key, "anthropic-version": "2023-06-01"},
                json={"model": s.anthropic_model, "max_tokens": 220, "system": system, "messages": history},
                timeout=timeout,
            )
            resp.raise_for_status()
            return "".join(block.get("text", "") for block in resp.json()["content"]).strip()
    except Exception as exc:  # pragma: no cover - network dependent
        log.warning("LLM call failed, falling back to deterministic reply: %s", exc)
    return None
