"""Public pictures: unauthenticated, two named sources only, cache-friendly."""

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from src.main import app
from src.storage import service as storage
from src.wxwatch.config import wxwatch_settings
from src.wxwatch.dependencies import get_session
from tests.wxwatch.test_migration import migrate

ROWS = [
    ("old.png", "2026-09-17T06:00:00Z", "100_cloud.png", "goes19", "goes19:cloud.png"),
    ("new.png", "2026-09-17T06:10:00Z", "101_cloud.png", "goes19", "goes19:cloud.png"),
    ("ir.png", "2026-09-17T06:05:00Z", "102_ir.png", "goes19", "goes19:ir.png"),
    ("other.png", "2026-09-17T07:00:00Z", "x.png", "cimss", "cimss:x"),
    ("gnca/rx.png", "2026-09-17T07:30:00Z", "rx.png", "gnca", "gnca:rx"),
    ("none.png", None, "103_none.png", "goes19", "goes19:none.png"),
    (
        "bad name!.png",
        "2026-09-17T06:20:00Z",
        "104_bad.png",
        "goes19",
        "goes19:bad.png",
    ),
    (
        "ec/old.png",
        "2026-09-17T03:00:00Z",
        "2026091703_medium-wind-10m.png",
        "ecmwf_charts",
        "ecmwf_charts:medium-wind-10m.png",
    ),
    (
        "ec/new.png",
        "2026-09-17T06:00:00Z",
        "2026091706_medium-wind-10m.png",
        "ecmwf_charts",
        "ecmwf_charts:medium-wind-10m.png",
    ),
]


@pytest.fixture
async def public_database(weather_engine):
    migrate(weather_engine)
    with weather_engine.begin() as connection:
        for path, observed, name, spider, key in ROWS:
            connection.exec_driver_sql(
                "INSERT INTO weather_images(storage_path, fetched_at, observation_time,"
                " name, spider_name, product_key) VALUES (%s, '2026-09-17T08:00:00Z',"
                " %s, %s, %s, %s)",
                (path, observed, name, spider, key),
            )
    engine = create_async_engine(
        weather_engine.url.set(drivername="postgresql+asyncpg"), poolclass=NullPool
    )
    sessions = async_sessionmaker(engine)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_session] = override
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_session, None)
        await engine.dispose()


@pytest.mark.no_db_reset
async def test_latest_is_anonymous_public_sources_only_newest_per_product(
    async_client, public_database
):
    assert public_database is None
    response = await async_client.get("/api/v1/wxwatch/public/latest")
    assert response.status_code == 200, response.text
    # Storm cache (owner decision 2026-11-15): a minute at the edge, at most.
    assert "max-age=60," in response.headers["cache-control"]
    assert "s-maxage" not in response.headers["cache-control"]
    assert "stale-while-revalidate=60," in response.headers["cache-control"]
    assert "stale-if-error" in response.headers["cache-control"]
    images = response.json()["images"]
    assert [image["product"] for image in images] == [
        "cloud.png",
        "ir.png",
        "medium-wind-10m.png",
    ]
    cloud = images[0]
    assert cloud["observed_at"].startswith("2026-09-17T06:10:00")
    assert cloud["image_url"].endswith(f"/wxwatch/public/images/{cloud['id']}")
    assert "NOAA" in cloud["attribution"]
    wind = images[2]
    assert wind["observed_at"].startswith("2026-09-17T06:00:00")
    assert wind["source"] == "ECMWF"
    assert "CC BY 4.0" in wind["attribution"]
    assert "not an official GMS forecast" in wind["attribution"]
    assert "storage_path" not in cloud
    assert "new.png" not in response.text
    assert "gnca" not in response.text
    assert "rx.png" not in response.text


@pytest.mark.no_db_reset
async def test_twenty_newer_satellite_pictures_leave_room_for_both_maps(
    async_client, public_database, weather_engine
):
    """Views and sizes together can be twenty products of one source."""
    assert public_database is None
    with weather_engine.begin() as connection:
        for path, observed, name, spider, key in [
            (
                f"sat/{number}.jpg",
                f"2026-09-17T07:{number:02d}:00Z",
                f"20262600700_view-{number}.jpg",
                "goes19",
                f"goes19:view-{number}.jpg",
            )
            for number in range(20)
        ] + [
            (
                "ec/waves.png",
                "2026-09-17T06:00:00Z",
                "2026091706_medium-wave.png",
                "ecmwf_charts",
                "ecmwf_charts:medium-wave.png",
            )
        ]:
            connection.exec_driver_sql(
                "INSERT INTO weather_images(storage_path, fetched_at, observation_time,"
                " name, spider_name, product_key) VALUES (%s, '2026-09-17T08:00:00Z',"
                " %s, %s, %s, %s)",
                (path, observed, name, spider, key),
            )

    response = await async_client.get("/api/v1/wxwatch/public/latest")

    images = response.json()["images"]
    assert len(images) == 20
    assert [image["product"] for image in images[:18]] == [
        f"view-{number}.jpg" for number in range(19, 1, -1)
    ]
    assert {image["product"] for image in images[18:]} == {
        "medium-wave.png",
        "medium-wind-10m.png",
    }


@pytest.mark.no_db_reset
async def test_latest_filters_by_product_and_returns_empty_honestly(
    async_client, public_database
):
    assert public_database is None
    one = await async_client.get("/api/v1/wxwatch/public/latest?product=ir.png")
    assert [i["product"] for i in one.json()["images"]] == ["ir.png"]
    wind = await async_client.get(
        "/api/v1/wxwatch/public/latest?product=medium-wind-10m.png"
    )
    assert [i["source"] for i in wind.json()["images"]] == ["ECMWF"]
    # The full key of another source is not a way in.
    other = await async_client.get("/api/v1/wxwatch/public/latest?product=cimss:x")
    assert other.json() == {"images": []}
    none = await async_client.get("/api/v1/wxwatch/public/latest?product=missing")
    assert none.status_code == 200
    assert none.json() == {"images": []}
    bad = await async_client.get("/api/v1/wxwatch/public/latest?product=a;b")
    assert bad.status_code == 422


@pytest.mark.no_db_reset
@pytest.mark.usefixtures("public_database")
@pytest.mark.parametrize("newer_first", [True, False])
@pytest.mark.parametrize("same_bytes", [False, True])
async def test_latest_prefers_newest_ecmwf_run_for_the_same_valid_time(
    async_client, monkeypatch, newer_first, same_bytes
):
    token = "x" * 40
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(token))
    monkeypatch.setattr(wxwatch_settings, "LOCAL_IMAGES_DIR", None)
    headers = {"Authorization": f"Bearer {token}"}
    archive = "/api/v1/wxwatch"
    run = await async_client.post(
        f"{archive}/runs", json={"source": "ecmwf_charts"}, headers=headers
    )
    assert run.status_code == 200, run.text

    newer = "2026-09-18T00:00:00Z"
    older = "2026-09-17T18:00:00Z"
    order = (newer, older) if newer_first else (older, newer)
    ids = {}
    for index, base_time in enumerate((*order, None, newer)):
        image_number = 0 if same_bytes and index < 2 else index
        response = await async_client.post(
            f"{archive}/ingest",
            json={
                "run_id": run.json()["id"],
                "name": "2026091803_medium-wind-10m.png",
                "storage_path": f"ecmwf_charts/wind-{image_number}.png",
                "image_url": "https://example.test/wind.png",
                "checksum": f"test-checksum-{image_number}",
                "observation_time": "2026-09-18T03:00:00Z",
                "fetched_at": "2026-09-18T04:00:00Z",
                "raw_metadata": {"base_time": base_time} if base_time else {},
                "time_basis": "filename",
            },
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert response.json()["created"] is True
        ids[base_time] = response.json()["id"]
        latest = await async_client.get(
            f"{archive}/public/latest?product=medium-wind-10m.png"
        )
        assert latest.status_code == 200, latest.text
        assert [image["id"] for image in latest.json()["images"]] == [
            ids.get(newer, ids.get(older))
        ]


@pytest.mark.no_db_reset
async def test_image_serves_local_file_or_signed_redirect(
    async_client, public_database, tmp_path, monkeypatch
):
    assert public_database is None
    latest = await async_client.get("/api/v1/wxwatch/public/latest")
    cloud_id = latest.json()["images"][0]["id"]
    url = f"/api/v1/wxwatch/public/images/{cloud_id}"

    (tmp_path / "new.png").write_bytes(b"\x89PNG-bytes")
    monkeypatch.setattr(wxwatch_settings, "LOCAL_IMAGES_DIR", tmp_path)
    local = await async_client.get(url)
    assert local.status_code == 200
    assert local.headers["content-type"] == "image/png"
    assert "public" in local.headers["cache-control"]
    assert "public, max-age=60," in local.headers["cache-control"]
    assert "s-maxage" not in local.headers["cache-control"]

    monkeypatch.setattr(wxwatch_settings, "LOCAL_IMAGES_DIR", None)
    monkeypatch.setattr(
        storage.storage_service,
        "presigned_download_url",
        lambda key, expires_in=None: f"https://signed.example/{key}?e={expires_in}",
    )
    redirect = await async_client.get(url, follow_redirects=False)
    assert redirect.status_code == 307
    assert redirect.headers["location"] == "https://signed.example/wxwatch/new.png?e=60"


@pytest.mark.no_db_reset
async def test_image_serves_the_ecmwf_map(
    async_client, public_database, tmp_path, monkeypatch
):
    assert public_database is None
    found = await async_client.get(
        "/api/v1/wxwatch/public/latest?product=medium-wind-10m.png"
    )
    (tmp_path / "ec").mkdir()
    (tmp_path / "ec/new.png").write_bytes(b"\x89PNG-map")
    monkeypatch.setattr(wxwatch_settings, "LOCAL_IMAGES_DIR", tmp_path)
    image = await async_client.get(
        f"/api/v1/wxwatch/public/images/{found.json()['images'][0]['id']}"
    )
    assert image.status_code == 200
    assert image.content == b"\x89PNG-map"


@pytest.mark.no_db_reset
async def test_image_refuses_other_sources_and_unknown_ids(
    async_client, public_database
):
    assert public_database is None
    with_other = await async_client.get("/api/v1/wxwatch/public/images/4")
    assert with_other.status_code == 404
    assert (
        await async_client.get("/api/v1/wxwatch/public/images/99999")
    ).status_code == 404
    assert (
        await async_client.get("/api/v1/wxwatch/public/images/abc")
    ).status_code == 422


@pytest.mark.no_db_reset
async def test_database_outage_is_unavailable_not_empty(async_client, monkeypatch):
    from src.wxwatch import database

    monkeypatch.setattr(database, "create_session", lambda: None)
    response = await async_client.get("/api/v1/wxwatch/public/latest")
    assert response.status_code == 503
