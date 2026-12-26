from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_env: str = "development"
    app_host: str = "0.0.0.0"
    app_port: int = 8000
    cors_origins: str = "*"

    database_url: str = "sqlite:///./twiggy.db"
    secret_key: str = "dev-twiggy-genie-secret-change-in-production"

    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"

    public_base_url: str = "http://localhost:8000"

    # Remote MCP Transport Security (DNS rebinding protection)
    mcp_enable_dns_rebinding_protection: bool = True
    mcp_allowed_hosts: str = ""
    mcp_allowed_origins: str = ""

    confirmation_ttl_seconds: int = 600
    order_stage_seconds: int = 20
    high_value_threshold_inr: int = 2000
    dataset_dir: str = "twiggy_genie_v1"


@lru_cache
def get_settings() -> Settings:
    return Settings()
