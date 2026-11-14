import os
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def _bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    database_url: str = field(
        default_factory=lambda: os.getenv("DATABASE_URL", f"sqlite:///{ROOT / 'data' / 'ambassadors.db'}")
    )
    verticals_dir: Path = field(default_factory=lambda: Path(os.getenv("VERTICALS_DIR", str(ROOT / "verticals"))))
    frontend_dir: Path = field(default_factory=lambda: Path(os.getenv("FRONTEND_DIR", str(ROOT / "frontend" / "out"))))
    llm_provider: str = field(default_factory=lambda: os.getenv("LLM_PROVIDER", "auto"))
    openai_api_key: str | None = field(default_factory=lambda: os.getenv("OPENAI_API_KEY") or None)
    openai_base_url: str = field(default_factory=lambda: os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1"))
    openai_model: str = field(default_factory=lambda: os.getenv("OPENAI_MODEL", "gpt-4o-mini"))
    anthropic_api_key: str | None = field(default_factory=lambda: os.getenv("ANTHROPIC_API_KEY") or None)
    anthropic_model: str = field(default_factory=lambda: os.getenv("ANTHROPIC_MODEL", "claude-3-5-haiku-latest"))
    step_interval_seconds: float = field(default_factory=lambda: float(os.getenv("STEP_INTERVAL_SECONDS", "1.1")))
    sync_workflows: bool = field(default_factory=lambda: _bool("SYNC_WORKFLOWS", False))
    demo_auth: bool = field(default_factory=lambda: _bool("DEMO_AUTH", True))
    seed_on_start: bool = field(default_factory=lambda: _bool("SEED_ON_START", True))
    twilio_enabled: bool = field(default_factory=lambda: _bool("FEATURE_TWILIO_SMS", False))


_settings: Settings | None = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings


def reset_settings() -> None:
    global _settings
    _settings = None
