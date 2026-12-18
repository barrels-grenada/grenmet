"""Every wxproducts write route stamps the signed-in user on the history (#2906).

The revision trails, aviation drafts and the product content store the user id only,
never a name or an email (the byline is ``forecasterId``); the routes look the name up
when it is shown (#3423).
"""

from uuid import uuid4

import httpx
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from src.auth import placeholders
from src.auth.models import User
from src.main import app
from src.wxproducts import service
from src.wxproducts.dependencies import ProductAuthor, get_author
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import current_input
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions
from tests.wxproducts.test_aviation import payload

BASE = "/api/v1/wxproducts"


async def test_write_routes_stamp_the_actor_and_refuse_a_forged_one(
    async_client: httpx.AsyncClient,
    weather_sessions,
    superuser_token_headers_async: dict[str, str],
    actor: User,
):
    headers = superuser_token_headers_async
    me = await async_client.get("/api/v1/auth/users/me", headers=headers)
    assert me.status_code == 200, me.text
    me_id = me.json()["id"]
    product = current_input(action="draft").model_dump(mode="json")
    draft = payload().model_dump(mode="json")
    system = {"name": "Invest 94L", "feature_type": "disturbance", "season": 2026}

    # A forged actor is refused on every write body.
    for path, body in (
        ("/products", product),
        ("/aviation/drafts", draft),
        ("/tropical-systems", system),
    ):
        forged = await async_client.post(
            BASE + path, headers=headers, json={**body, "actor_id": "forged"}
        )
        assert forged.status_code == 422, path

    app.dependency_overrides[get_author] = lambda: ProductAuthor(
        user=actor, allowed_kinds=["aviation"]
    )
    try:
        saved = await async_client.post(
            BASE + "/aviation/drafts", headers=headers, json=draft
        )
    finally:
        app.dependency_overrides.pop(get_author, None)
    assert saved.status_code == 200, saved.text
    # The aviation draft is stamped by the author override (a different user id),
    # so the check below reads it from the draft row.
    saved = await async_client.post(BASE + "/products", headers=headers, json=product)
    assert saved.status_code == 200, saved.text
    created = await async_client.post(
        BASE + "/tropical-systems", headers=headers, json=system
    )
    assert created.status_code == 201, created.text
    patched = await async_client.patch(
        f"{BASE}/tropical-systems/{created.json()['id']}",
        headers=headers,
        json={"name": "Tropical Storm Kirk"},
    )
    assert patched.status_code == 200, patched.text

    async with weather_sessions() as session:
        product_rows = (
            await session.execute(
                text("SELECT actor_id, actor_name FROM authored_product_revisions")
            )
        ).all()
        aviation_rows = (
            await session.execute(
                text("SELECT actor_id, actor_name FROM aviation_draft_revisions")
            )
        ).all()
        change_rows = (
            await session.execute(
                text("SELECT actor_id, actor_name FROM tropical_system_changes")
            )
        ).all()
    assert [tuple(row) for row in product_rows] == [(me_id, None)]
    assert [tuple(row) for row in aviation_rows] == [(str(actor.id), None)]
    assert [tuple(row) for row in change_rows] == [(me_id, None)] * 2
    async with weather_sessions() as session:
        drafts = (
            await session.execute(
                text("SELECT actor_id, actor_name FROM aviation_drafts")
            )
        ).all()
    assert [tuple(row) for row in drafts] == [(str(actor.id), None)]

    history = await async_client.get(
        f"{BASE}/products/{product['id']}/history", headers=headers
    )
    assert history.status_code == 200, history.text
    assert history.json()["history"][0]["actorName"] == me.json()["full_name"]


async def test_product_content_stores_the_forecaster_id_and_reads_resolve_the_name(
    async_client: httpx.AsyncClient,
    weather_sessions,
    superuser_token_headers_async: dict[str, str],
    monkeypatch,
    caplog,
):
    headers = superuser_token_headers_async
    me = (await async_client.get("/api/v1/auth/users/me", headers=headers)).json()
    product = current_input(action="publish")
    product.values["forecaster"] = "Typed Name"
    body = product.model_dump(mode="json")
    saved = await async_client.post(BASE + "/products", headers=headers, json=body)
    assert saved.status_code == 200, saved.text

    async with weather_sessions() as session:
        rows = (
            (
                await session.execute(
                    text(
                        "SELECT content -> 'values' FROM authored_product_revisions "
                        "UNION ALL SELECT draft -> 'values' FROM authored_products "
                        "UNION ALL SELECT published -> 'values' FROM authored_products"
                    )
                )
            )
            .scalars()
            .all()
        )
    assert len(rows) == 3
    for values in rows:
        assert values["forecasterId"] == me["id"]
        assert "forecaster" not in values
    if me["full_name"]:
        assert me["full_name"] not in str(rows)
    assert me["email"] not in str(rows)

    name = me["full_name"] or service.NEUTRAL_BYLINE
    assert saved.json()["values"]["forecaster"] == name
    assert "forecasterId" not in saved.json()["values"]
    listed = await async_client.get(BASE + "/products", headers=headers)
    assert listed.json()["products"][0]["values"]["forecaster"] == name
    public = await async_client.get(f"{BASE}/public/products/{product.id}")
    assert public.status_code == 200, public.text
    assert public.json()["values"]["forecaster"] == name
    assert "forecasterId" not in public.text
    for path in ("/public/products", "/public/issued-products"):
        feed = await async_client.get(BASE + path)
        assert feed.status_code == 200, feed.text
        [item] = feed.json()["products"]
        assert item["values"]["forecaster"] == name, path
        assert "forecasterId" not in feed.text
        assert me["email"] not in feed.text

    # A failed name lookup gives a neutral byline, not a failed weather read.
    def broken():
        raise OperationalError("select", {}, Exception("main database down"))

    monkeypatch.setattr(service, "async_session_factory", broken)
    caplog.set_level("WARNING", logger=service.logger.name)
    feed = await async_client.get(BASE + "/public/products")
    assert feed.status_code == 200, feed.text
    assert feed.json()["products"][0]["values"]["forecaster"] == service.NEUTRAL_BYLINE
    # The log names the error class and no personal data (#4084).
    assert "OperationalError" in caplog.text
    assert me["email"] not in caplog.text
    if me["full_name"]:
        assert me["full_name"] not in caplog.text

    # The signed-in history routes fall back too instead of returning 500.
    caplog.clear()
    history = await async_client.get(
        f"{BASE}/products/{product.id}/history", headers=headers
    )
    assert history.status_code == 200, history.text
    assert {h["actorName"] for h in history.json()["history"]} == {
        service.NEUTRAL_BYLINE
    }
    assert "OperationalError" in caplog.text
    assert me["email"] not in caplog.text


async def test_unknown_or_anonymised_forecaster_reads_as_former_staff():
    gone = {"values": {"forecasterId": str(uuid4()), "area": "x"}}
    legacy = {"values": {"forecaster": "Old Name"}}
    named = await service.name_forecasters([gone, legacy])
    assert named[0]["values"] == {"forecaster": "Former staff member", "area": "x"}
    assert named[1] == legacy
    assert "forecasterId" in gone["values"]  # the input is not changed

    # The exact fields the auth anonymiser leaves: a name and a placeholder email.
    anonymised = User(id=uuid4(), first_name="Deleted", last_name="user")
    anonymised.email = placeholders.placeholder_email("abc")
    assert service.display_name(anonymised) == "Former staff member"
    unnamed = User(id=uuid4(), email="someone@example.test")
    assert service.display_name(unnamed) == "GMS forecaster"
