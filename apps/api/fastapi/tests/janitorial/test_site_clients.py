"""Sites belong to a client organisation; contractors serve sites (#2926 slice 2)."""

import logging
from collections.abc import Callable

import httpx
import pytest
from sqlalchemy import Engine, text

from tests.janitorial.test_portal_api import BASE, MANAGER

STAFF_ONLY = ("janitorial.view", "janitorial.staff.manage", "janitorial.shifts.manage")


async def _site(client: httpx.AsyncClient, code: str = "GND") -> dict[str, object]:
    response = await client.get(f"{BASE}/catalogue")
    site = next(s for s in response.json()["sites"] if s["code"] == code)
    links: dict[str, object] = (
        await client.get(f"{BASE}/sites/{site['id']}/links")
    ).json()
    return links


async def _contractor(client: httpx.AsyncClient, name: str = "CleanCo") -> str:
    response = await client.post(f"{BASE}/contractors", json={"name": name})
    return str(response.json()["id"])


@pytest.mark.usefixtures("orgs")
async def test_a_site_client_is_set_through_the_api(
    api: Callable[..., httpx.AsyncClient], orgs: dict[str, str]
) -> None:
    async with api(*MANAGER) as client:
        site = await _site(client)
        assert site["clientOrganisationId"] is None
        done = await client.put(
            f"{BASE}/sites/{site['siteId']}/client",
            json={"organisationSlug": "cleanco", "expectedRevision": site["revision"]},
        )
        again = await client.get(f"{BASE}/sites/{site['siteId']}/links")
        # a stale revision is refused
        stale = await client.put(
            f"{BASE}/sites/{site['siteId']}/client",
            json={"organisationSlug": None, "expectedRevision": site["revision"]},
        )
        cleared = await client.put(
            f"{BASE}/sites/{site['siteId']}/client",
            json={
                "organisationSlug": None,
                "expectedRevision": done.json()["revision"],
            },
        )
    assert done.status_code == 200
    assert done.json()["clientOrganisationId"] == orgs["cleanco"]
    assert done.json()["clientOrganisationSlug"] == "cleanco"
    assert again.json()["clientOrganisationId"] == orgs["cleanco"]
    assert stale.status_code == 409
    assert cleared.json()["clientOrganisationId"] is None


@pytest.mark.usefixtures("orgs")
async def test_a_site_client_must_be_an_active_organisation(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        site = await _site(client)
        responses = [
            await client.put(
                f"{BASE}/sites/{site['siteId']}/client",
                json={"organisationSlug": slug, "expectedRevision": site["revision"]},
            )
            for slug in ("no-such-organisation", "closed-cleaners")
        ]
        missing = await client.put(
            f"{BASE}/sites/999999/client",
            json={"organisationSlug": "cleanco", "expectedRevision": 1},
        )
    assert [r.status_code for r in responses] == [422, 422]
    assert responses[0].json() == responses[1].json()
    assert missing.status_code == 404


@pytest.mark.usefixtures("orgs")
async def test_a_site_client_needs_no_janitor_app(
    api: Callable[..., httpx.AsyncClient], orgs: dict[str, str]
) -> None:
    """Engineering decision (#2926, from the #3459 review): a client reads through
    its site link and needs no entitlement of its own (7 Dec model), so an active
    organisation without the Janitor app can be a site's client. A contractor
    link still needs the app (its cleaners work in it)."""
    async with api(*MANAGER) as client:
        site = await _site(client)
        client_link = await client.put(
            f"{BASE}/sites/{site['siteId']}/client",
            json={
                "organisationSlug": "plain-bakery",
                "expectedRevision": site["revision"],
            },
        )
        contractor = await _contractor(client)
        contractor_link = await client.put(
            f"{BASE}/contractors/{contractor}/organisation",
            json={"organisationSlug": "plain-bakery", "expectedRevision": 1},
        )
    assert client_link.status_code == 200, client_link.text
    assert client_link.json()["clientOrganisationSlug"] == "plain-bakery"
    assert contractor_link.status_code == 422
    assert orgs["cleanco"]


@pytest.mark.usefixtures("orgs")
async def test_only_scope_managers_and_superusers_link_sites(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        site = await _site(client)
        contractor = await _contractor(client)
    body = {"organisationSlug": "cleanco", "expectedRevision": site["revision"]}
    serve = {"startsOn": "2026-12-01"}
    for keys in (STAFF_ONLY, ("janitorial.view",), ()):
        async with api(*keys) as client:
            codes = [
                (await client.put(f"{BASE}/sites/{site['siteId']}/client", json=body)),
                (
                    await client.put(
                        f"{BASE}/sites/{site['siteId']}/contractors/{contractor}",
                        json=serve,
                    )
                ),
                (await client.get(f"{BASE}/sites/{site['siteId']}/links")),
            ]
        assert [r.status_code for r in codes] == [403, 403, 403]
    async with api(superuser=True) as client:
        ok = await client.put(f"{BASE}/sites/{site['siteId']}/client", json=body)
    assert ok.status_code == 200


@pytest.mark.usefixtures("orgs")
async def test_a_contractor_serves_sites_of_two_clients(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        gnd = await _site(client, "GND")
        cru = await _site(client, "CRU")
        contractor = await _contractor(client)
        for site, slug in ((gnd, "cleanco"), (cru, "other-cleaners")):
            await client.put(
                f"{BASE}/sites/{site['siteId']}/client",
                json={"organisationSlug": slug, "expectedRevision": site["revision"]},
            )
        first = await client.put(
            f"{BASE}/sites/{gnd['siteId']}/contractors/{contractor}",
            json={"startsOn": "2026-12-01"},
        )
        second = await client.put(
            f"{BASE}/sites/{cru['siteId']}/contractors/{contractor}",
            json={"startsOn": "2026-12-05", "endsOn": "2027-06-30"},
        )
        changed = await client.put(
            f"{BASE}/sites/{gnd['siteId']}/contractors/{contractor}",
            json={
                "startsOn": "2026-12-01",
                "endsOn": "2027-01-31",
                "expectedRevision": first.json()["contractors"][0]["revision"],
            },
        )
        stale = await client.put(
            f"{BASE}/sites/{gnd['siteId']}/contractors/{contractor}",
            json={
                "startsOn": "2026-12-01",
                "endsOn": None,
                "expectedRevision": first.json()["contractors"][0]["revision"],
            },
        )
        missing = await client.put(
            f"{BASE}/sites/{gnd['siteId']}/contractors/{contractor}",
            json={"startsOn": "2026-12-01"},
        )
        backwards = await client.put(
            f"{BASE}/sites/{gnd['siteId']}/contractors/{contractor}",
            json={"startsOn": "2026-12-01", "endsOn": "2026-11-01"},
        )
        unknown = await client.put(
            f"{BASE}/sites/{gnd['siteId']}/contractors/"
            "00000000-0000-4000-8000-000000000001",
            json={"startsOn": "2026-12-01"},
        )
    assert first.status_code == second.status_code == 200
    assert [c["startsOn"] for c in first.json()["contractors"]] == ["2026-12-01"]
    assert second.json()["contractors"][0]["endsOn"] == "2027-06-30"
    assert len(changed.json()["contractors"]) == 1  # one row per contractor and site
    assert changed.json()["contractors"][0]["endsOn"] == "2027-01-31"
    assert changed.json()["contractors"][0]["revision"] == 2
    assert stale.status_code == 409  # a stale call cannot reopen an ended link
    assert missing.status_code == 409
    assert backwards.status_code == 422
    assert unknown.status_code == 404


@pytest.mark.usefixtures("orgs")
async def test_site_links_are_written_to_history(
    api: Callable[..., httpx.AsyncClient], fresh_weather_engine: Engine
) -> None:
    async with api(*MANAGER) as client:
        site = await _site(client)
        contractor = await _contractor(client)
        await client.put(
            f"{BASE}/sites/{site['siteId']}/client",
            json={"organisationSlug": "cleanco", "expectedRevision": site["revision"]},
        )
        for ends, revision in ((None, None), ("2027-01-31", 1)):
            await client.put(
                f"{BASE}/sites/{site['siteId']}/contractors/{contractor}",
                json={
                    "startsOn": "2026-12-01",
                    "endsOn": ends,
                    "expectedRevision": revision,
                },
            )
    with fresh_weather_engine.connect() as connection:
        actions = (
            connection.execute(
                text(
                    "SELECT entity || ':' || action FROM change_events ORDER BY recorded_at"
                )
            )
            .scalars()
            .all()
        )
    assert [a for a in actions if a.startswith(("site", "contractor_site"))] == [
        "site:client_set",
        "contractor_site:created",
        "contractor_site:updated",
    ]


@pytest.mark.usefixtures("orgs")
async def test_an_inactive_contractor_link_can_still_be_ended(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        site = await _site(client)
        made = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        other = await _contractor(client, "OtherCo")
        linked = await client.put(
            f"{BASE}/sites/{site['siteId']}/contractors/{made['id']}",
            json={"startsOn": "2026-12-01"},
        )
        await client.patch(
            f"{BASE}/contractors/{made['id']}",
            json={
                "name": "CleanCo",
                "active": False,
                "expectedRevision": made["revision"],
            },
        )
        ended = await client.put(
            f"{BASE}/sites/{site['siteId']}/contractors/{made['id']}",
            json={
                "startsOn": "2026-12-01",
                "endsOn": "2026-12-15",
                "expectedRevision": linked.json()["contractors"][0]["revision"],
            },
        )
        await client.patch(
            f"{BASE}/contractors/{other}",
            json={"name": "OtherCo", "active": False, "expectedRevision": 1},
        )
        new = await client.put(
            f"{BASE}/sites/{site['siteId']}/contractors/{other}",
            json={"startsOn": "2026-12-01"},
        )
    assert ended.status_code == 200
    assert ended.json()["contractors"][0]["endsOn"] == "2026-12-15"
    assert new.status_code == 404  # a new link needs an active contractor


@pytest.mark.usefixtures("orgs")
async def test_a_denied_site_link_is_logged(
    api: Callable[..., httpx.AsyncClient], caplog: pytest.LogCaptureFixture
) -> None:
    async with api(*MANAGER) as client:
        site = await _site(client)
    body = {"organisationSlug": "cleanco", "expectedRevision": site["revision"]}
    caplog.set_level(logging.WARNING)
    async with api(*STAFF_ONLY) as client:
        denied = await client.put(f"{BASE}/sites/{site['siteId']}/client", json=body)
    assert denied.status_code == 403
    records = [r for r in caplog.records if r.message == "Permission denied"]
    assert [getattr(r, "permission_key", None) for r in records] == [
        "janitorial.scope.manage"
    ]
