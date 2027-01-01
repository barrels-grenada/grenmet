import uuid

import pytest
from fastapi import Response
from sqlalchemy import select

from src.audit import registry
from src.audit.models import AuditEntry
from src.auth import closures
from src.auth.account_deletion import AccountDeletion
from src.exceptions import AuthorizationError
from src.guarding import duties, rounds, router, schemas, shifts
from src.guarding.account_deletion import on_account_deleted
from src.guarding.models import Duty, Round, Workplace
from src.organisations import role_bundles, service
from src.organisations.dependencies import OrgContext
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import make_org

from .support import HERE, REPORT, World, grant

pytestmark = pytest.mark.asyncio


async def test_each_role_holds_the_one_before_it() -> None:
    officer, supervisor, manager = (
        role_bundles.ROLE_BUNDLES[f"guarding-{name}"]
        for name in ("officer", "supervisor", "manager")
    )
    assert officer < supervisor < manager


async def test_an_owner_and_a_plain_member_see_nothing(w: World) -> None:
    for person in (w.owner, w.plain):
        assert (await w.call("/me", by=person))["can"] in (
            [],
            ["guarding.team.manage"],
        )
        for path in ("/board", f"/people?airport={HERE}", "/reports", "/setup"):
            await w.call(path, by=person, code=403)
        await w.call("/reports", REPORT, by=person, code=403)


async def test_an_officer_cannot_do_a_supervisors_work(w: World) -> None:
    post = await w.post()
    await w.call("/shifts/start", {"airport": HERE}, by=w.officer, code=403)
    await w.call(f"/people?airport={HERE}", by=w.officer, code=403)
    await w.call("/setup", by=w.officer, code=403)
    await w.call("/setup", by=w.supervisor, code=403)
    body = {"post_id": post, "officer_id": str(w.other.id)}
    await w.call("/duties/assign", body, by=w.officer, code=403)


async def test_nothing_opens_until_the_organisation_has_the_product(w: World) -> None:
    organisation = await make_org(
        w.db, "Not switched on", members=((w.officer, MembershipRole.MEMBER),)
    )
    await w.db.commit()
    await grant(w.db, organisation.id, w.officer, "officer")
    for path in ("/me", "/board", "/reports"):
        answer = await w.send("GET", path, by=w.officer, org=organisation.id)
        assert answer.status_code == 403


async def test_the_history_keeps_no_words_and_only_a_manager_reads_it(
    w: World,
) -> None:
    from src.guarding.audit import _may_read

    await w.post("Private post")
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    await w.call(
        f"/reports/{made['id']}/notes", {"text": "Private"}, by=w.officer, code=201
    )
    await w.call(
        f"/reports/{made['id']}/close", {"outcome": "Private"}, by=w.supervisor
    )
    rows = (
        await w.db.scalars(
            select(AuditEntry).where(AuditEntry.entity_type == "guarding")
        )
    ).all()
    assert rows
    kept = " ".join(str(vars(row)) for row in rows)
    assert "rivate" not in kept
    assert "unattended_item" not in kept
    masked = registry.sensitive_fields("guarding_duty")
    assert {"officer_id", "post_id"} <= masked
    assert {"airport", "round_point_id"} <= registry.sensitive_fields("guarding_report")
    assert await _may_read(w.db, w.manager, w.org)
    for person in (w.owner, w.supervisor, w.plain):
        assert not await _may_read(w.db, person, w.org)


async def test_work_checks_the_account_after_resolving_the_request(w: World) -> None:
    post, patrol = await w.post(), await w.patrol()
    supervisor = w.supervisor
    report = await w.call("/reports", REPORT, by=supervisor, code=201)
    member = await service.resolve_membership(
        w.db, user_id=supervisor.id, organisation_id=w.org
    )
    org = OrgContext(member.organisation, member.membership, supervisor)
    await closures.close(w.db, user_id=supervisor.id, erase_business_contacts=False)
    await w.db.commit()
    with pytest.raises(AuthorizationError):
        await rounds.start(w.db, org, uuid.UUID(patrol))
    with pytest.raises(AuthorizationError):
        await duties.place(w.db, org, schemas.GuardDutyTake(post_id=uuid.UUID(post)))
    with pytest.raises(AuthorizationError):
        await shifts.start(w.db, org, HERE)
    with pytest.raises(AuthorizationError):
        await router.create_report(
            session=w.db,
            org=org,
            response=Response(),
            key="new-report",
            payload=schemas.GuardReportCreate.model_validate(REPORT),
        )
    with pytest.raises(AuthorizationError):
        await router.add_report_note(
            session=w.db,
            org=org,
            response=Response(),
            key="new-note",
            report_id=uuid.UUID(report["id"]),
            payload=schemas.GuardReportNoteCreate(text="More detail"),
        )


@pytest.mark.parametrize("all_checked", [False, True])
async def test_closing_ends_work_and_restoring_leaves_it_ended(
    w: World, all_checked: bool
) -> None:
    post, patrol = await w.post(), await w.patrol()
    officer = w.officer.id
    await w.take(post, w.officer)
    walk = await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    if all_checked:
        for point in walk["points"]:
            await w.call(
                f"/rounds/{walk['id']}/points/{point['id']}",
                {"result": "ok"},
                by=w.officer,
            )

    closure = await closures.close(w.db, user_id=officer, erase_business_contacts=False)
    assert "guarding" not in closure.paused
    await w.db.commit()
    body = {"post_id": post, "officer_id": str(officer)}
    await w.call("/duties/assign", body, by=w.supervisor, code=422)

    async def check_ended() -> None:
        board = await w.board(w.supervisor)
        assert board["posts"][0]["officers"] == []
        assert board["patrols"][0]["walking"] == 0
        assert board["patrols"][0]["complete"] == int(all_checked)
        assert board["patrols"][0]["stopped"] == int(not all_checked)
        ended = await w.db.scalar(
            select(Duty.ended_at).where(Duty.officer_id == officer)
        )
        assert ended is not None
        assert (
            await w.db.scalar(
                select(Round.finished_at).where(Round.officer_id == officer)
            )
            == ended
        )
        assert await w.db.scalar(
            select(Workplace.id).where(Workplace.user_id == officer)
        )

    await check_ended()
    await closures.restore(w.db, user_id=officer)
    await w.db.commit()
    await check_ended()


async def test_a_deleted_account_leaves_no_open_post_or_round(w: World) -> None:
    post, patrol = await w.post(), await w.patrol()
    await w.take(post, w.officer)
    await w.call("/rounds", {"patrol_id": patrol}, by=w.officer, code=201)
    await on_account_deleted(
        w.db, AccountDeletion(user_id=w.officer.id, now=utc_now(), organisations=())
    )
    await w.db.commit()
    assert not await w.db.scalar(select(Duty.id).where(Duty.ended_at.is_(None)))
    assert not await w.db.scalar(select(Round.id).where(Round.finished_at.is_(None)))


async def test_another_organisation_finds_nothing(w: World) -> None:
    stranger = await make_user(w.db)
    organisation = await make_org(
        w.db,
        "Another airport",
        members=((stranger, MembershipRole.MEMBER),),
        apps=("guarding",),
    )
    await w.db.commit()
    await grant(w.db, organisation.id, stranger, "manager")
    post = await w.post()
    made = await w.call("/reports", REPORT, by=w.officer, code=201)
    for method, path, body in (
        ("GET", f"/reports/{made['id']}", None),
        ("POST", "/duties", {"post_id": post}),
        ("PATCH", f"/posts/{post}", {"revision": 1, "name": "Taken"}),
        ("GET", f"/rounds/{uuid.uuid4()}", None),
    ):
        answer = await w.send(method, path, body, by=stranger, org=organisation.id)
        assert answer.status_code == 404, path
    board = await w.send(
        "GET", f"/board?airport={HERE}", by=stranger, org=organisation.id
    )
    assert board.json()["posts"] == []
