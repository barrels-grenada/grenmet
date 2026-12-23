from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine

from src import db_timeouts

from .config import janitorial_settings

_engine: AsyncEngine | None = None


def get_engine() -> AsyncEngine | None:
    global _engine
    if _engine is None and janitorial_settings.DATABASE_URL:
        url = make_url(janitorial_settings.DATABASE_URL)
        if url.get_backend_name() != "postgresql":
            raise ValueError("JANITORIAL_DATABASE_URL must use PostgreSQL")
        _engine = create_async_engine(
            url.set(drivername="postgresql+asyncpg"),
            hide_parameters=True,
            **db_timeouts.async_pool_options(),
        )
        db_timeouts.install_asyncpg_settings(_engine, include_idle_in_transaction=True)
    return _engine


def create_session() -> AsyncSession | None:
    engine = get_engine()
    return AsyncSession(engine, expire_on_commit=False) if engine else None


async def close_engine() -> None:
    global _engine
    if _engine is not None:
        await _engine.dispose()
        _engine = None
