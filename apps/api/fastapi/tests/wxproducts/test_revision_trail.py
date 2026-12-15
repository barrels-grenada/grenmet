"""Every wxproducts write route stamps the signed-in user on the history (#2906).

The revision trails and aviation drafts store the user id only, never a name or an
email; the history routes look the name up when it is shown. (Product revision
content still carries the forecaster byline the sheet prints: #3423.)
"""

import httpx
from sqlalchemy import text

from src.auth.models import User
from src.main import app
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
