"""Janitorial portal API: access, catalogue edits, people, scope and shifts."""

from collections.abc import AsyncGenerator, Callable, Collection
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from alembic import command
from src.auth.browser import get_browser_or_token_user
from src.auth.models import Permission, Role, User
from src.database import async_session_factory
from src.dependencies import get_db
from src.janitorial.dependencies import get_cleaner_user
from src.janitorial.people import service as people_service
from src.janitorial.router import get_session
from src.main import app
from src.organisations import service as organisations_service

ROOT = Path(__file__).resolve().parents[2]
BASE = "/api/v1/janitorial"

SEED = """
INSERT INTO buildings (id, name, code, sort_order, site_id, kind) VALUES
  (1, 'Terminal', 'terminal', 1, 1, 'terminal'),
  (2, 'Tower', 'tower', 2, 1, 'auxiliary');
INSERT INTO areas (id, building_id, name, sort_order) VALUES
  (10, 1, 'Restrooms', 1), (11, 1, 'Check-in Hall', 2), (20, 2, 'Whole building', 1);
INSERT INTO activities (id, slug, name) VALUES (1, 'clean-mirrors', 'Clean Mirrors');
INSERT INTO area_tasks (id, area_id, activity_id, freq_count, freq_period_value,
                        freq_period_unit) VALUES (100, 10, 1, 1, 15, 'minute');
SELECT setval(pg_get_serial_sequence(name, 'id'), 1000)
FROM unnest(ARRAY['buildings', 'areas', 'activities', 'area_tasks']) AS name;
"""

MANAGER = (
    "janitorial.view",
    "janitorial.catalogue.manage",
    "janitorial.staff.manage",
    "janitorial.shifts.manage",
    "janitorial.scope.manage",
)
SUPERVISOR = ("janitorial.view", "janitorial.shifts.manage")


class Accounts:
    """Stand-in for Barrels Login lookups through the auth service."""

    def __init__(self) -> None:
        self.by_email: dict[str, User] = {}

    def add(self, email: str, first: str, last: str) -> User:
        user = User(
            id=uuid4(),
            email=email,
            first_name=first,
            last_name=last,
            is_active=True,
        )
        self.by_email[email] = user
        return user

    async def get_user_by_email(self, *, email: str, **_kwargs: Any) -> User | None:
        return self.by_email.get(email)

    async def get_user_by_id(self, *, user_id: UUID, **_kwargs: Any) -> User | None:
        return next((u for u in self.by_email.values() if u.id == user_id), None)

    async def get_users_by_ids(
        self, *, user_ids: Collection[UUID], **_kwargs: Any
    ) -> dict[UUID, User]:
        return {u.id: u for u in self.by_email.values() if u.id in set(user_ids)}


def _user(*keys: str, user_id: UUID | None = None, superuser: bool = False) -> User:
    return User(
        id=user_id or uuid4(),
        email="gaa@example.test",
        is_active=True,
        is_superuser=superuser,
        registration_pending=False,
        roles=[Role(name="test", permissions=[Permission(key=key) for key in keys])],
    )


@pytest.fixture
def accounts(monkeypatch: pytest.MonkeyPatch) -> Accounts:
    fake = Accounts()
    monkeypatch.setattr(people_service, "auth_service", fake)
    return fake


@pytest.fixture
async def api(
    fresh_weather_engine: Engine,
) -> AsyncGenerator[Callable[..., httpx.AsyncClient]]:
    config = Config(str(ROOT / "src/janitorial/alembic.ini"))
    config.attributes["expected_database"] = fresh_weather_engine.url.database
    with fresh_weather_engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        connection.execute(text(SEED))
    engine = create_async_engine(
        fresh_weather_engine.url.set(drivername="postgresql+asyncpg"),
        poolclass=NullPool,
    )

    async def session() -> AsyncGenerator[AsyncSession]:
        async with AsyncSession(engine, expire_on_commit=False) as value:
            yield value

    async def no_main_db() -> AsyncGenerator[None]:
        yield None

    app.dependency_overrides[get_session] = session
    app.dependency_overrides[get_db] = no_main_db

    def client(
        *keys: str, user_id: UUID | None = None, superuser: bool = False
    ) -> httpx.AsyncClient:
        user = _user(*keys, user_id=user_id, superuser=superuser)
        app.dependency_overrides[get_browser_or_token_user] = lambda: user
        app.dependency_overrides[get_cleaner_user] = lambda: user
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        )

    try:
        yield client
    finally:
        for dependency in (
            get_session,
            get_db,
            get_browser_or_token_user,
            get_cleaner_user,
        ):
            app.dependency_overrides.pop(dependency, None)
        await engine.dispose()


async def test_access_flags_follow_permissions_and_grants(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        manager = (await client.get(f"{BASE}/access")).json()
    async with api(*SUPERVISOR) as client:
        supervisor = (await client.get(f"{BASE}/access")).json()
    assert manager["canManageScope"] is True
    assert manager["buildingIds"] is None
    assert supervisor == {
        "canView": True,
        "canManageCatalogue": False,
        "canManageStaff": False,
        "canManageShifts": True,
        "canManageScope": False,
        "buildingIds": [],
    }


async def test_catalogue_needs_view_and_is_scoped_to_granted_buildings(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    async with api() as client:
        assert (await client.get(f"{BASE}/catalogue")).status_code == 403

    supervisor = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*SUPERVISOR, user_id=supervisor.id) as client:
        before = (await client.get(f"{BASE}/catalogue")).json()
    assert before["buildings"] == []
    assert [site["code"] for site in before["sites"]] == ["GND", "CRU"]

    async with api(*MANAGER) as client:
        granted = await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [2]}
        )
    assert granted.status_code == 201

    async with api(*SUPERVISOR, user_id=supervisor.id) as client:
        after = (await client.get(f"{BASE}/catalogue", params={"site": "gnd"})).json()
    (tower,) = after["buildings"]
    assert tower["name"] == "Tower"
    assert tower["areas"][0]["code"] == "GND-A0020"


async def test_catalogue_returns_area_attributes_and_tasks(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        response = await client.get(f"{BASE}/catalogue", params={"site": "GND"})
    terminal = response.json()["buildings"][0]
    restrooms = terminal["areas"][0]
    assert restrooms["spaceType"] == "restroom"
    assert restrooms["cleanlinessLevel"] == 1
    assert restrooms["tasks"][0] == {
        "id": 100,
        "activity": "Clean Mirrors",
        "frequency": {"count": 1, "periodValue": 15, "periodUnit": "minute"},
        "mode": None,
        "active": True,
        "revision": 1,
    }
    assert terminal["areas"][1]["spaceType"] == "concourse"


async def test_lauriston_can_be_built_in_the_portal(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        building = await client.post(
            f"{BASE}/buildings",
            json={"siteId": 2, "name": "Lauriston Terminal", "kind": "terminal"},
        )
        assert building.status_code == 201
        building_id = building.json()["id"]
        section = await client.post(
            f"{BASE}/sections", json={"buildingId": building_id, "name": "Arrivals"}
        )
        area = await client.post(
            f"{BASE}/areas",
            json={
                "buildingId": building_id,
                "sectionId": section.json()["id"],
                "name": "Washrooms",
            },
        )
        assert area.status_code == 201
        task = await client.post(
            f"{BASE}/areas/{area.json()['id']}/tasks",
            json={
                "activity": "clean mirrors",
                "frequency": {"count": 2, "periodValue": 1, "periodUnit": "day"},
            },
        )
        catalogue = (await client.get(f"{BASE}/catalogue?site=CRU")).json()

    created = area.json()
    assert created["code"].startswith("CRU-A")
    assert (created["spaceType"], created["cleanlinessLevel"]) == ("restroom", 1)
    # Activities are matched by slug, not duplicated from free text.
    assert task.json()["activity"] == "Clean Mirrors"
    assert [b["name"] for b in catalogue["buildings"]] == ["Lauriston Terminal"]


async def test_supervisors_cannot_add_buildings_or_edit_other_buildings(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    editor = accounts.add("ed@gaa.example.com", "Eve", "Editor")
    keys = ("janitorial.view", "janitorial.catalogue.manage")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": "ed@gaa.example.com", "buildingIds": [1]}
        )
    async with api(*keys, user_id=editor.id) as client:
        new_building = await client.post(
            f"{BASE}/buildings", json={"siteId": 1, "name": "Hangar"}
        )
        tower_area = await client.patch(
            f"{BASE}/areas/20",
            json={
                "sectionId": None,
                "name": "Tower",
                "spaceType": "technical",
                "cleanlinessLevel": 3,
                "quantity": 1,
                "active": True,
                "expectedRevision": 1,
            },
        )
        terminal_area = await client.patch(
            f"{BASE}/areas/11",
            json={
                "sectionId": None,
                "name": "Check-in Hall",
                "spaceType": "concourse",
                "cleanlinessLevel": 2,
                "quantity": 1,
                "active": True,
                "expectedRevision": 1,
            },
        )
    assert new_building.status_code == 403
    assert tower_area.status_code == 403
    assert terminal_area.status_code == 200
    assert terminal_area.json()["revision"] == 2


async def test_stale_revisions_conflict_and_history_is_recorded(
    api: Callable[..., httpx.AsyncClient], fresh_weather_engine: Engine
) -> None:
    body = {
        "sectionId": None,
        "name": "Restrooms (Arrivals)",
        "spaceType": "restroom",
        "cleanlinessLevel": 1,
        "quantity": 4,
        "active": True,
        "expectedRevision": 1,
    }
    async with api(*MANAGER) as client:
        first = await client.patch(f"{BASE}/areas/10", json=body)
        stale = await client.patch(f"{BASE}/areas/10", json={**body, "quantity": 5})
        retired = await client.patch(
            f"{BASE}/areas/10", json={**body, "active": False, "expectedRevision": 2}
        )
    assert first.status_code == 200
    assert stale.status_code == 409
    assert retired.json()["active"] is False
    with fresh_weather_engine.connect() as connection:
        events = connection.execute(
            text("""
                SELECT revision, changes FROM change_events
                WHERE entity = 'area' AND entity_id = '10' ORDER BY revision
            """)
        ).all()
        still_there = connection.execute(
            text("SELECT count(*) FROM areas WHERE id = 10")
        ).scalar_one()
    assert [revision for revision, _ in events] == [2, 3]
    assert events[0][1]["quantity"] == [1, 4]
    assert still_there == 1


async def test_staff_are_added_by_barrels_login_email(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("maria@cleanco.example.com", "Maria", "Joseph")
    async with api(*MANAGER) as client:
        contractor = await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        contractor_id = contractor.json()["id"]
        missing = await client.post(
            f"{BASE}/staff",
            json={"email": "nobody@cleanco.example.com", "contractorId": contractor_id},
        )
        added = await client.post(
            f"{BASE}/staff",
            json={
                "email": "maria@cleanco.example.com",
                "contractorId": contractor_id,
                "badgeNo": "C-014",
            },
        )
        again = await client.post(
            f"{BASE}/staff",
            json={"email": "maria@cleanco.example.com", "contractorId": contractor_id},
        )
        listing = (await client.get(f"{BASE}/staff")).json()
    assert missing.status_code == 404
    assert "Create the account first" in missing.json()["detail"]
    assert added.status_code == 201
    assert added.json()["name"] == "Maria Joseph"
    assert again.status_code == 409
    assert listing["contractors"][0]["name"] == "CleanCo"
    assert listing["staff"][0]["badgeNo"] == "C-014"


async def test_grants_are_listed_and_revoked(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        created = await client.post(
            f"{BASE}/grants",
            json={"email": "sup@gaa.example.com", "buildingIds": [1, 2]},
        )
        repeat = await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [1]}
        )
        grant_id = created.json()[0]["id"]
        revoked = await client.post(f"{BASE}/grants/{grant_id}/revoke")
        listing = (await client.get(f"{BASE}/grants")).json()
    async with api(*SUPERVISOR) as client:
        forbidden = await client.get(f"{BASE}/grants")
    assert [grant["buildingId"] for grant in created.json()] == [1, 2]
    assert repeat.json() == []
    assert revoked.status_code == 204
    assert [grant["buildingId"] for grant in listing] == [2]
    assert forbidden.status_code == 403


async def test_shift_board_patterns_zones_and_assignments(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("maria@cleanco.example.com", "Maria", "Joseph")
    async with api(*MANAGER) as client:
        contractor = await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        staff = await client.post(
            f"{BASE}/staff",
            json={
                "email": "maria@cleanco.example.com",
                "contractorId": contractor.json()["id"],
            },
        )
        night = await client.post(
            f"{BASE}/shift-patterns",
            json={"siteId": 1, "name": "Night", "startsAt": "22:00", "endsAt": "06:00"},
        )
        wrong_site = await client.post(
            f"{BASE}/zones", json={"siteId": 2, "name": "Bad", "areaIds": [10]}
        )
        zone = await client.post(
            f"{BASE}/zones",
            json={"siteId": 1, "name": "Terminal restrooms", "areaIds": [10, 11]},
        )
        assignment = {
            "workDate": "2026-10-05",
            "shiftPatternId": night.json()["id"],
            "staffId": staff.json()["id"],
            "zoneId": zone.json()["id"],
        }
        first = await client.post(f"{BASE}/shift-assignments", json=assignment)
        double = await client.post(f"{BASE}/shift-assignments", json=assignment)
        cancelled = await client.patch(
            f"{BASE}/shift-assignments/{first.json()['id']}",
            json={
                "shiftPatternId": night.json()["id"],
                "zoneId": zone.json()["id"],
                "status": "cancelled",
                "expectedRevision": 1,
            },
        )
        rebooked = await client.post(f"{BASE}/shift-assignments", json=assignment)
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={"site": "GND", "from": "2026-10-05", "to": "2026-10-11"},
            )
        ).json()
        too_long = await client.get(
            f"{BASE}/shifts",
            params={"site": "GND", "from": "2026-10-01", "to": "2027-01-01"},
        )
    assert night.json()["endsAt"] == "06:00"
    assert wrong_site.status_code == 422
    assert zone.json()["areaIds"] == [10, 11]
    assert first.status_code == 201
    assert double.status_code == 409
    assert cancelled.json()["status"] == "cancelled"
    assert rebooked.status_code == 201
    assert sorted(row["status"] for row in board["assignments"]) == [
        "cancelled",
        "scheduled",
    ]
    assert too_long.status_code == 422


@pytest.mark.usefixtures("accounts")
async def test_oversized_zone_area_ids_are_a_validation_error(
    api: Callable[..., httpx.AsyncClient],
) -> None:
    async with api(*MANAGER) as client:
        created = await client.post(
            f"{BASE}/zones", json={"siteId": 1, "name": "Big", "areaIds": [2**31]}
        )
        oversized_site = await client.post(
            f"{BASE}/zones", json={"siteId": 2**31, "name": "Big", "areaIds": []}
        )
    assert created.status_code == 422
    assert oversized_site.status_code == 422


async def test_supervisors_only_see_and_manage_zones_in_their_buildings(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    supervisor = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/zones", json={"siteId": 1, "name": "Terminal", "areaIds": [10]}
        )
        await client.post(
            f"{BASE}/zones", json={"siteId": 1, "name": "Tower", "areaIds": [20]}
        )
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [1]}
        )
    async with api(*SUPERVISOR, user_id=supervisor.id) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={"site": "GND", "from": "2026-10-05", "to": "2026-10-05"},
            )
        ).json()
        out_of_scope = await client.post(
            f"{BASE}/zones", json={"siteId": 1, "name": "Mixed", "areaIds": [10, 20]}
        )
    assert [zone["name"] for zone in board["zones"]] == ["Terminal"]
    assert out_of_scope.status_code == 403


# --- Tier 2 (#2909): permissions per route, building scope, validation, revisions ---

AREA_BODY = {
    "sectionId": None,
    "name": "Check-in Hall",
    "spaceType": "concourse",
    "cleanlinessLevel": 2,
    "quantity": 1,
    "active": True,
    "expectedRevision": 1,
}
TASK_BODY = {
    "activity": "Clean Mirrors",
    "frequency": {"count": 1, "periodValue": 15, "periodUnit": "minute"},
}
EDITOR = ("janitorial.view", "janitorial.catalogue.manage")


async def test_signed_out_callers_are_refused_everywhere() -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        for path in ("access", "catalogue", "staff", "grants", "shifts"):
            assert (await client.get(f"{BASE}/{path}")).status_code == 401, path


@pytest.mark.parametrize(
    "path", ["catalogue", "staff", "shifts?site=GND&from=2026-10-05&to=2026-10-06"]
)
async def test_reading_needs_janitorial_view(
    api: Callable[..., httpx.AsyncClient], path: str
) -> None:
    async with api("janitorial.catalogue.manage", "janitorial.staff.manage") as client:
        assert (await client.get(f"{BASE}/{path}")).status_code == 403


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("POST", "buildings", {"siteId": 1, "name": "Hangar"}),
        ("POST", "sections", {"buildingId": 1, "name": "Arrivals"}),
        ("POST", "areas", {"buildingId": 1, "name": "Gate"}),
        ("POST", "areas/10/tasks", TASK_BODY),
        ("PATCH", "areas/10", AREA_BODY),
        ("POST", "contractors", {"name": "CleanCo"}),
        ("POST", "staff", {"email": "x@gaa.example.com", "contractorId": str(uuid4())}),
        (
            "POST",
            "shift-patterns",
            {"siteId": 1, "name": "Day", "startsAt": "06:00", "endsAt": "14:00"},
        ),
        ("POST", "zones", {"siteId": 1, "name": "Z", "areaIds": [10]}),
        (
            "POST",
            "shift-assignments",
            {
                "workDate": "2026-10-05",
                "shiftPatternId": 1,
                "staffId": str(uuid4()),
                "zoneId": 1,
            },
        ),
        ("POST", "grants", {"email": "x@gaa.example.com", "buildingIds": [1]}),
        ("GET", "grants", None),
    ],
)
async def test_writes_refuse_a_viewer_who_lacks_the_route_key(
    api: Callable[..., httpx.AsyncClient],
    method: str,
    path: str,
    body: dict[str, Any] | None,
) -> None:
    async with api("janitorial.view") as client:
        response = await client.request(method, f"{BASE}/{path}", json=body)
    assert response.status_code == 403, response.text


async def test_each_manage_key_opens_only_its_own_area(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    pattern = {"siteId": 1, "name": "Day", "startsAt": "06:00", "endsAt": "14:00"}
    # Staff and shifts managers are not catalogue managers, and vice versa.
    async with api("janitorial.view", "janitorial.staff.manage") as client:
        assert (
            await client.post(f"{BASE}/shift-patterns", json=pattern)
        ).status_code == 403
        assert (
            await client.post(f"{BASE}/contractors", json={"name": "A"})
        ).status_code == 201
    supervisor = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": supervisor.email, "buildingIds": [1]}
        )
    async with api(*SUPERVISOR, user_id=supervisor.id) as client:
        assert (
            await client.post(f"{BASE}/contractors", json={"name": "B"})
        ).status_code == 403
        assert (
            await client.post(f"{BASE}/shift-patterns", json=pattern)
        ).status_code == 201
    async with api(*EDITOR) as client:
        assert (
            await client.post(f"{BASE}/contractors", json={"name": "C"})
        ).status_code == 403
        assert (
            await client.post(f"{BASE}/shift-patterns", json=pattern)
        ).status_code == 403


async def test_a_grant_covers_only_its_building_for_every_catalogue_write(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    editor = accounts.add("ed@gaa.example.com", "Eve", "Editor")
    async with api(*MANAGER) as client:
        await client.post(
            f"{BASE}/grants", json={"email": "ed@gaa.example.com", "buildingIds": [1]}
        )
    async with api(*EDITOR, user_id=editor.id) as client:
        own_section = await client.post(
            f"{BASE}/sections", json={"buildingId": 1, "name": "Arrivals"}
        )
        own_area = await client.post(
            f"{BASE}/areas", json={"buildingId": 1, "name": "Gate lounge"}
        )
        own_task = await client.post(f"{BASE}/areas/10/tasks", json=TASK_BODY)
        other_section = await client.post(
            f"{BASE}/sections", json={"buildingId": 2, "name": "Hidden"}
        )
        other_area = await client.post(
            f"{BASE}/areas", json={"buildingId": 2, "name": "Hidden"}
        )
        other_task = await client.post(f"{BASE}/areas/20/tasks", json=TASK_BODY)
        move_into_other = await client.patch(
            f"{BASE}/buildings/2",
            json={
                "name": "Renamed",
                "kind": "auxiliary",
                "active": True,
                "expectedRevision": 1,
            },
        )
        task_update = await client.patch(
            f"{BASE}/tasks/100",
            json={**TASK_BODY, "active": False, "expectedRevision": 1},
        )
    assert own_section.status_code == 201
    assert own_area.status_code == 201
    assert own_task.status_code == 201
    assert other_section.status_code == 403
    assert other_area.status_code == 403
    assert other_task.status_code == 403
    assert move_into_other.status_code == 403
    assert task_update.status_code == 200
    # The refused writes changed nothing.
    async with api(*MANAGER) as client:
        catalogue = (
            await client.get(f"{BASE}/catalogue", params={"site": "GND"})
        ).json()
    tower = next(b for b in catalogue["buildings"] if b["id"] == 2)
    assert tower["name"] == "Tower"
    assert [a["name"] for a in tower["areas"]] == ["Whole building"]


async def test_revoking_a_grant_removes_access_immediately(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    editor = accounts.add("ed@gaa.example.com", "Eve", "Editor")
    async with api(*MANAGER) as client:
        grants = await client.post(
            f"{BASE}/grants", json={"email": "ed@gaa.example.com", "buildingIds": [1]}
        )
    async with api(*EDITOR, user_id=editor.id) as client:
        before = await client.post(
            f"{BASE}/sections", json={"buildingId": 1, "name": "One"}
        )
    async with api(*MANAGER) as client:
        await client.post(f"{BASE}/grants/{grants.json()[0]['id']}/revoke")
    async with api(*EDITOR, user_id=editor.id) as client:
        after = await client.post(
            f"{BASE}/sections", json={"buildingId": 1, "name": "Two"}
        )
        catalogue = (await client.get(f"{BASE}/catalogue")).json()
        access = (await client.get(f"{BASE}/access")).json()
    assert before.status_code == 201
    assert after.status_code == 403
    assert catalogue["buildings"] == []
    assert access["buildingIds"] == []


async def test_only_scope_managers_hand_out_or_revoke_grants(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    async with api(*MANAGER) as client:
        created = await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [1]}
        )
        unknown_email = await client.post(
            f"{BASE}/grants",
            json={"email": "ghost@gaa.example.com", "buildingIds": [1]},
        )
        no_buildings = await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": []}
        )
        missing_building = await client.post(
            f"{BASE}/grants",
            json={"email": "sup@gaa.example.com", "buildingIds": [999]},
        )
    grant_id = created.json()[0]["id"]
    async with api(
        "janitorial.view",
        "janitorial.catalogue.manage",
        "janitorial.staff.manage",
        "janitorial.shifts.manage",
    ) as client:
        revoke = await client.post(f"{BASE}/grants/{grant_id}/revoke")
    assert revoke.status_code == 403
    assert unknown_email.status_code == 404
    assert no_buildings.status_code == 422
    assert missing_building.status_code == 404
    async with api(*MANAGER) as client:
        listing = (await client.get(f"{BASE}/grants")).json()
        revoked_twice = [
            await client.post(f"{BASE}/grants/{grant_id}/revoke") for _ in range(2)
        ]
    assert [g["buildingId"] for g in listing] == [1]
    assert revoked_twice[0].status_code == 204
    assert revoked_twice[1].status_code == 404


async def test_stale_revisions_are_refused_for_every_editable_record(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("maria@cleanco.example.com", "Maria", "Joseph")
    async with api(*MANAGER) as client:
        contractor = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        staff = (
            await client.post(
                f"{BASE}/staff",
                json={
                    "email": "maria@cleanco.example.com",
                    "contractorId": contractor["id"],
                },
            )
        ).json()
        contractor_body = {"name": "CleanCo 2", "active": True, "expectedRevision": 1}
        first = await client.patch(
            f"{BASE}/contractors/{contractor['id']}", json=contractor_body
        )
        stale_contractor = await client.patch(
            f"{BASE}/contractors/{contractor['id']}", json=contractor_body
        )
        staff_body = {
            "contractorId": contractor["id"],
            "role": "contractor_supervisor",
            "badgeNo": "B-1",
            "active": True,
            "expectedRevision": 1,
        }
        promoted = await client.patch(f"{BASE}/staff/{staff['id']}", json=staff_body)
        stale_staff = await client.patch(f"{BASE}/staff/{staff['id']}", json=staff_body)
        task_body = {**TASK_BODY, "active": True, "expectedRevision": 1}
        task_first = await client.patch(
            f"{BASE}/tasks/100", json={**task_body, "mode": "walk"}
        )
        stale_task = await client.patch(
            f"{BASE}/tasks/100", json={**task_body, "mode": "wipe"}
        )
        building_body = {
            "name": "Terminal 2",
            "kind": "terminal",
            "active": True,
            "expectedRevision": 1,
        }
        building_first = await client.patch(f"{BASE}/buildings/1", json=building_body)
        stale_building = await client.patch(f"{BASE}/buildings/1", json=building_body)
    assert (first.status_code, first.json()["revision"]) == (200, 2)
    assert stale_contractor.status_code == 409
    assert promoted.status_code == 200
    assert promoted.json()["role"] == "contractor_supervisor"
    assert stale_staff.status_code == 409
    assert task_first.status_code == 200
    assert stale_task.status_code == 409
    assert building_first.status_code == 200
    assert stale_building.status_code == 409


async def test_staff_rules_badges_contractors_and_deactivation(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("a@cleanco.example.com", "Ann", "A")
    accounts.add("b@cleanco.example.com", "Bob", "B")
    async with api(*MANAGER) as client:
        contractor = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        duplicate = await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        no_contractor = await client.post(
            f"{BASE}/staff",
            json={"email": "a@cleanco.example.com", "contractorId": str(uuid4())},
        )
        ann = await client.post(
            f"{BASE}/staff",
            json={
                "email": "a@cleanco.example.com",
                "contractorId": contractor["id"],
                "badgeNo": "C-1",
            },
        )
        same_badge = await client.post(
            f"{BASE}/staff",
            json={
                "email": "b@cleanco.example.com",
                "contractorId": contractor["id"],
                "badgeNo": "C-1",
            },
        )
        bad_role = await client.post(
            f"{BASE}/staff",
            json={
                "email": "b@cleanco.example.com",
                "contractorId": contractor["id"],
                "role": "boss",
            },
        )
        retired = await client.patch(
            f"{BASE}/staff/{ann.json()['id']}",
            json={
                "contractorId": contractor["id"],
                "role": "cleaner",
                "badgeNo": "C-1",
                "active": False,
                "expectedRevision": 1,
            },
        )
        unknown = await client.patch(
            f"{BASE}/staff/{uuid4()}",
            json={
                "contractorId": contractor["id"],
                "role": "cleaner",
                "badgeNo": None,
                "active": True,
                "expectedRevision": 1,
            },
        )
        listing = (await client.get(f"{BASE}/staff")).json()
    assert duplicate.status_code == 409
    assert no_contractor.status_code == 404
    assert ann.status_code == 201
    assert same_badge.status_code == 409
    assert bad_role.status_code == 422
    assert retired.json()["active"] is False
    assert unknown.status_code == 404
    # Deactivated, never deleted.
    assert [s["active"] for s in listing["staff"]] == [False]


async def test_shift_input_is_validated_and_scoped(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    accounts.add("maria@cleanco.example.com", "Maria", "Joseph")
    async with api(*MANAGER) as client:
        contractor = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        staff = (
            await client.post(
                f"{BASE}/staff",
                json={
                    "email": "maria@cleanco.example.com",
                    "contractorId": contractor["id"],
                },
            )
        ).json()
        bad_clock = await client.post(
            f"{BASE}/shift-patterns",
            json={"siteId": 1, "name": "Bad", "startsAt": "25:00", "endsAt": "06:00"},
        )
        unknown_site = await client.post(
            f"{BASE}/shift-patterns",
            json={"siteId": 999, "name": "Day", "startsAt": "06:00", "endsAt": "14:00"},
        )
        day = (
            await client.post(
                f"{BASE}/shift-patterns",
                json={
                    "siteId": 1,
                    "name": "Day",
                    "startsAt": "06:00",
                    "endsAt": "14:00",
                },
            )
        ).json()
        zone = (
            await client.post(
                f"{BASE}/zones", json={"siteId": 1, "name": "T", "areaIds": [10]}
            )
        ).json()
        missing_staff = await client.post(
            f"{BASE}/shift-assignments",
            json={
                "workDate": "2026-10-05",
                "shiftPatternId": day["id"],
                "staffId": str(uuid4()),
                "zoneId": zone["id"],
            },
        )
        missing_zone = await client.post(
            f"{BASE}/shift-assignments",
            json={
                "workDate": "2026-10-05",
                "shiftPatternId": day["id"],
                "staffId": staff["id"],
                "zoneId": 9999,
            },
        )
        bad_date = await client.post(
            f"{BASE}/shift-assignments",
            json={
                "workDate": "not-a-date",
                "shiftPatternId": day["id"],
                "staffId": staff["id"],
                "zoneId": zone["id"],
            },
        )
        backwards = await client.get(
            f"{BASE}/shifts",
            params={"site": "GND", "from": "2026-10-09", "to": "2026-10-05"},
        )
        unknown_board = await client.get(
            f"{BASE}/shifts",
            params={"site": "NOPE", "from": "2026-10-05", "to": "2026-10-06"},
        )
    assert bad_clock.status_code == 422
    assert unknown_site.status_code == 404
    assert missing_staff.status_code == 404
    assert missing_zone.status_code == 404
    assert bad_date.status_code == 422
    assert backwards.status_code == 422
    assert unknown_board.status_code == 422


async def test_a_supervisor_cannot_assign_into_a_zone_outside_their_buildings(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    supervisor = accounts.add("sup@gaa.example.com", "Sam", "Supervisor")
    accounts.add("maria@cleanco.example.com", "Maria", "Joseph")
    async with api(*MANAGER) as client:
        contractor = (
            await client.post(f"{BASE}/contractors", json={"name": "CleanCo"})
        ).json()
        staff = (
            await client.post(
                f"{BASE}/staff",
                json={
                    "email": "maria@cleanco.example.com",
                    "contractorId": contractor["id"],
                },
            )
        ).json()
        day = (
            await client.post(
                f"{BASE}/shift-patterns",
                json={
                    "siteId": 1,
                    "name": "Day",
                    "startsAt": "06:00",
                    "endsAt": "14:00",
                },
            )
        ).json()
        tower_zone = (
            await client.post(
                f"{BASE}/zones", json={"siteId": 1, "name": "Tower", "areaIds": [20]}
            )
        ).json()
        await client.post(
            f"{BASE}/grants", json={"email": "sup@gaa.example.com", "buildingIds": [1]}
        )
    async with api(*SUPERVISOR, user_id=supervisor.id) as client:
        refused = await client.post(
            f"{BASE}/shift-assignments",
            json={
                "workDate": "2026-10-05",
                "shiftPatternId": day["id"],
                "staffId": staff["id"],
                "zoneId": tower_zone["id"],
            },
        )
    assert refused.status_code == 403
    async with api(*MANAGER) as client:
        board = (
            await client.get(
                f"{BASE}/shifts",
                params={"site": "GND", "from": "2026-10-05", "to": "2026-10-05"},
            )
        ).json()
    assert board["assignments"] == []


@pytest.fixture
async def orgs(
    api: Callable[..., httpx.AsyncClient], db_async: AsyncSession
) -> AsyncGenerator[dict[str, str]]:
    """Real platform organisations on the main test database (slug -> id), and the
    API's main-database dependency pointed at it. Take it after ``api``."""
    _ = api
    made = {}
    for slug in ("cleanco", "other-cleaners", "third-cleaners"):
        organisation = await organisations_service.create_organisation(
            db_async, name=slug.replace("-", " ").title(), slug=slug
        )
        made[slug] = organisation.id
    for organisation_id in made.values():
        await organisations_service.set_app_enabled(
            db_async,
            organisation_id=organisation_id,
            app_key="janitorial",
            enabled=True,
        )
    await organisations_service.create_organisation(
        db_async, name="Plain Bakery", slug="plain-bakery"
    )
    suspended = await organisations_service.create_organisation(
        db_async, name="Closed Cleaners", slug="closed-cleaners"
    )
    suspended.status = "suspended"
    await db_async.commit()

    async def main() -> AsyncGenerator[AsyncSession]:
        async with async_session_factory() as value:
            yield value

    app.dependency_overrides[get_db] = main
    return made
