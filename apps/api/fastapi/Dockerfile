# syntax=docker/dockerfile:1.7
FROM ghcr.io/marcus100/base/python:3.14-slim-bookworm@sha256:b295aff0442bf828c71e01c8e6f4eab2076635fd84acc31099132efda6baffb7

# Install uv
COPY --from=ghcr.io/astral-sh/uv:0.13.8@sha256:5cc1805e2426484abca4ad46ea783bab281fdb225fd82d8ce6d66a81254bac85 /uv /bin/uv

# uv runs again at container start (prestart.sh syncs, api/worker use `uv run`),
# so point HOME and the uv cache at a directory appuser owns. UV_LINK_MODE=copy
# copies out of the build cache mount instead of hardlinking across filesystems.
ENV UV_LINK_MODE=copy \
    HOME=/home/appuser \
    UV_CACHE_DIR=/home/appuser/.cache/uv \
    PATH="/app/.venv/bin:$PATH"

# WeasyPrint (forecast PDFs) lays out text with Pango/HarfBuzz/fontconfig.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz0b libfontconfig1 libexpat1 \
    && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libexpat1)" ge '2.5.0-1+deb12u4' \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Create the non-root user before anything lands in /app. Doing this first means
# every later layer is written with the right ownership, so no recursive chown is
# needed over the venv (that chown cost ~135s and duplicated the whole venv).
# uid 1000 matches the host user, keeping bind-mounted source writable.
RUN groupadd -r appuser \
    && useradd -r -g appuser -u 1000 -m appuser \
    && mkdir -p /app/nhc-archive /home/appuser/.cache/uv \
    && chown appuser:appuser /app /app/nhc-archive \
    && chown -R appuser:appuser /home/appuser/.cache

USER appuser
WORKDIR /app

# Copy the workspace definition and member metadata first for layer caching.
COPY --chown=appuser:appuser pyproject.toml uv.lock ./
COPY --chown=appuser:appuser apps/api/fastapi/pyproject.toml apps/api/fastapi/pyproject.toml
COPY --chown=appuser:appuser scripts/scrapy-wxwatch/pyproject.toml scripts/scrapy-wxwatch/pyproject.toml
COPY --chown=appuser:appuser scripts/sutron-collector/pyproject.toml scripts/sutron-collector/pyproject.toml
COPY --chown=appuser:appuser scripts/gnc-collector/pyproject.toml scripts/gnc-collector/pyproject.toml
COPY --chown=appuser:appuser scripts/gms-ingest/pyproject.toml scripts/gms-ingest/pyproject.toml
COPY --chown=appuser:appuser notebooks/pyproject.toml notebooks/pyproject.toml
COPY --chown=appuser:appuser geonetcast/pyproject.toml geonetcast/pyproject.toml

# Install only FastAPI dependencies. Workspace packages are installed after the
# application source is copied, keeping this expensive layer cacheable.
RUN --mount=type=cache,target=/home/appuser/.cache/uv,uid=1000,gid=1000 \
    uv sync --frozen --package fast-back --no-install-workspace

# Copy application code
WORKDIR /app/apps/api/fastapi
COPY --chown=appuser:appuser scripts/gms-ingest /app/scripts/gms-ingest
COPY --chown=appuser:appuser apps/api/fastapi/src ./src
COPY --chown=appuser:appuser apps/api/fastapi/alembic ./alembic
COPY --chown=appuser:appuser apps/api/fastapi/alembic.ini ./alembic.ini
COPY --chown=appuser:appuser apps/api/fastapi/email-templates ./email-templates
COPY --chown=appuser:appuser apps/api/fastapi/scripts ./scripts
COPY --chown=appuser:appuser apps/api/fastapi/seed ./seed

# Install the FastAPI workspace member now that its source is present.
RUN --mount=type=cache,target=/home/appuser/.cache/uv,uid=1000,gid=1000 \
    uv sync --frozen --package fast-back --package gms-ingest

# Fetch the pinned WMO IWXXM schemas (not committed; no licence upstream) for offline
# validation. The build fails if a pinned file does not match its SHA-256.
RUN uv run --frozen --package fast-back python -m scripts.fetch_iwxxm_schemas

# Expose port (8000 is standard)
EXPOSE 8000

# Run the application
CMD ["uv", "run", "--frozen", "--package", "fast-back", "uvicorn", "src.main:app", "--host", "0.0.0.0", "--port", "8000"]
