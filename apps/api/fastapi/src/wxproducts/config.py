from pydantic_settings import BaseSettings, SettingsConfigDict


class WxProductsConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="WXPRODUCTS_",
        env_file=".env.local",
        extra="ignore",
        env_ignore_empty=True,
    )
    DATABASE_URL: str | None = None
    # This process's pool for this database. The defaults are SQLAlchemy's; the
    # worker is given less (docs/env.md connection budget).
    DATABASE_POOL_SIZE: int = 5
    DATABASE_MAX_OVERFLOW: int = 10


wxproducts_settings = WxProductsConfig()
