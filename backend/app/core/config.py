from pathlib import Path
from typing import List
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_BACKEND_DIR = Path(__file__).resolve().parents[2]
_ROOT_DIR = _BACKEND_DIR.parent


class Settings(BaseSettings):
    # Application Info
    APP_ENV: str = Field(default="development", description="Environment: development, testing, production")
    APP_NAME: str = Field(default="Multimodal Document Intelligence API")
    APP_VERSION: str = Field(default="0.1.0")
    APP_HOST: str = Field(default="0.0.0.0")
    APP_PORT: int = Field(default=8000)
    LOG_LEVEL: str = Field(default="INFO")

    # Security & CORS
    CORS_ORIGINS: str = Field(
        default="http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173",
        description="Comma-separated list of allowed CORS origins"
    )
    INTERNAL_SERVICE_SECRET: str = Field(default="")

    # Storage & Uploads
    STORAGE_ROOT: str = Field(default=str(_BACKEND_DIR / "data" / "storage"))
    MAX_UPLOAD_SIZE_BYTES: int = Field(default=25 * 1024 * 1024)  # 25 MB

    # PostgreSQL Database
    POSTGRES_USER: str = Field(default="mdi_user")
    POSTGRES_PASSWORD: str = Field(default="mdi_password_local_dev")
    POSTGRES_DB: str = Field(default="mdi_db")
    POSTGRES_HOST: str = Field(default="localhost")
    POSTGRES_PORT: int = Field(default=5433)

    # Full async database connection URL
    DATABASE_URL: str = Field(default="")

    # Retrieval & Embeddings
    EMBEDDING_DIM: int = Field(default=384)
    RAG_MIN_RELEVANCE_SCORE: float = Field(default=0.14)
    RAG_MAX_EVIDENCE: int = Field(default=6)

    # AI Provider Cascade (mirrors root .env settings if configured)
    AI_PROVIDER_ORDER: str = Field(default="gemini,groq,openrouter,ollama")
    AI_MAX_RETRIES: int = Field(default=2)
    AI_RETRY_BASE_DELAY_MS: int = Field(default=250)
    GEMINI_API_KEY: str = Field(default="")
    GEMINI_API_KEYS: str = Field(default="")
    GEMINI_MODEL: str = Field(default="gemini-2.5-flash")
    GEMINI_VISION_MODEL: str = Field(default="gemini-2.5-flash")
    GROQ_API_KEY: str = Field(default="")
    GROQ_API_KEYS: str = Field(default="")
    GROQ_MODEL: str = Field(default="llama-3.1-8b-instant")
    GROQ_VISION_MODEL: str = Field(default="llama-3.2-11b-vision-preview")
    OPENROUTER_API_KEY: str = Field(default="")
    OPENROUTER_BASE_URL: str = Field(default="https://openrouter.ai/api/v1")
    OPENROUTER_MODEL: str = Field(default="google/gemini-2.0-flash-exp:free")
    OPENROUTER_FALLBACK_MODELS: str = Field(default="meta-llama/llama-3.3-70b-instruct:free,qwen/qwen-2.5-72b-instruct:free")
    OLLAMA_BASE_URL: str = Field(default="http://localhost:11434/v1")
    OLLAMA_MODEL: str = Field(default="llama3.2:1b")

    model_config = SettingsConfigDict(
        env_file=(str(_ROOT_DIR / ".env"), str(_BACKEND_DIR / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True
    )

    @field_validator("DATABASE_URL", mode="before")
    def assemble_db_connection(cls, v: str, info) -> str:
        if isinstance(v, str) and v.strip():
            return v.strip()
        data = info.data
        user = data.get("POSTGRES_USER", "mdi_user")
        pwd = data.get("POSTGRES_PASSWORD", "mdi_password_local_dev")
        host = data.get("POSTGRES_HOST", "localhost")
        port = data.get("POSTGRES_PORT", 5433)
        db = data.get("POSTGRES_DB", "mdi_db")
        return f"postgresql+asyncpg://{user}:{pwd}@{host}:{port}/{db}"

    @property
    def cors_origins_list(self) -> List[str]:
        return [origin.strip() for origin in self.CORS_ORIGINS.split(",") if origin.strip()]

    @property
    def storage_root_path(self) -> Path:
        return Path(self.STORAGE_ROOT).resolve()


settings = Settings()
