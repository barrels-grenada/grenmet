"""Ask to join: a person names an organisation, an administrator answers."""

import asyncio
import re
from datetime import timedelta
from functools import partial
from pathlib import Path

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import apps
from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.permissions import seed_permissions_and_roles_async
from src.exceptions import AppException
from src.notifications.models import OutboundEmail
from src.organisations import join_requests, product_hooks
from src.organisations.models import (
    JoinRequest,
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    OrganisationStatus,
)
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from src.worker import retention
from tests.auth.test_account_app_session import _direct_token
from tests.dependency_policy import missing_dependency
from tests.factories import make_user
from tests.organisations import support
from tests.organisations.support import headers_for
from tests.organisations.test_superuser_admin_powers import _mfa_superuser

API = "/api/v1/organisations"
MINE = f"{API}/me/join-requests"
ADMIN = f"{API}/admin/join-requests"


@pytest.fixture(autouse=True)
def _totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


#: Only an organisation that Barrels has verified is found by its name.
make_org = partial(support.make_org, verified=True)


def _to(org_id: str) -> str:
    return f"{API}/{org_id}/join-requests"


async def _ask(
    client: httpx.AsyncClient, user: User, organisation: str, app: str | None = None
) -> httpx.Response:
    return await client.post(
        MINE, json={"organisation": organisation, "app": app}, headers=headers_for(user)
    )


async def _decide(
    client: httpx.AsyncClient, user: User, org_id: str, request_id: str, accept: bool
) -> httpx.Response:
    return await client.post(
        f"{API}/{org_id}/join-requests/{request_id}/decision",
        json={"accept": accept},
        headers=headers_for(user, org_id),
    )


async def _role(db: AsyncSession, org_id: str, user: User) -> str | None:
    return await db.scalar(
        select(Membership.role).where(
            Membership.organisation_id == org_id,
            Membership.user_id == user.id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )


async def _mails(db: AsyncSession, user: User) -> list[OutboundEmail]:
    rows = await db.scalars(
        select(OutboundEmail)
        .where(OutboundEmail.to_email == user.email.lower())
        .order_by(OutboundEmail.created_at)
    )
    return list(rows.all())


@pytest.mark.parametrize("typed", ["Spice Isle Bakery", " spice-isle  BAKERY. "])
async def test_ask_and_accept_makes_a_plain_member(
    async_client: httpx.AsyncClient, db_async: AsyncSession, typed: str
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async, "Spice Isle Bakery", members=((owner, MembershipRole.OWNER),)
    )

    asked = await _ask(async_client, guest, typed, "shopkeeper")
    assert asked.status_code == 200, asked.text
    assert asked.json()["typed_name"] == typed.strip()
    assert asked.json()["status"] == "pending"
    assert await _role(db_async, org.id, guest) is None

    (mail,) = await _mails(db_async, owner)
    assert mail.subject == "Somebody asks to join Spice Isle Bakery"
    assert mail.organisation_id == org.id
    assert f"{auth_settings.ACCOUNT_APP_URL}/organisations" in str(mail.props)
    assert "because you manage Spice Isle Bakery" in str(mail.props)

    listed = await async_client.get(_to(org.id), headers=headers_for(owner, org.id))
    (row,) = listed.json()
    assert row["email"] == guest.email
    assert row["already_member"] is False

    done = await _decide(async_client, owner, org.id, row["id"], True)
    assert done.status_code == 204, done.text
    assert await _role(db_async, org.id, guest) == "member"
    assert [m.subject for m in await _mails(db_async, guest)] == [
        "You are now part of Spice Isle Bakery"
    ]
    again = await _decide(async_client, owner, org.id, row["id"], False)
    assert again.status_code == 409
    assert (await async_client.get(MINE, headers=headers_for(guest))).json() == []


async def test_the_answer_never_says_whether_the_organisation_exists(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    await make_org(db_async, "Real Co", members=((owner, MembershipRole.OWNER),))
    closed = await make_org(
        db_async, "Closed Co", members=((owner, MembershipRole.OWNER),)
    )
    closed.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()

    answers = [
        await _ask(async_client, guest, name)
        for name in ("Real Co", "Closed Co", "No Such Co")
    ]
    assert {a.status_code for a in answers} == {200}
    assert len({tuple(sorted(a.json())) for a in answers}) == 1
    assert {a.json()["status"] for a in answers} == {"pending"}
    mine = (await async_client.get(MINE, headers=headers_for(guest))).json()
    assert {m["typed_name"] for m in mine} == {"Real Co", "Closed Co", "No Such Co"}
    # Only the real one reached anybody.
    assert len(await _mails(db_async, owner)) == 1


async def test_two_organisations_with_one_name_match_nobody_but_the_code_does(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    first = await make_org(
        db_async, "Twin Shop!", members=((owner, MembershipRole.OWNER),)
    )
    first.slug = "twin-first"
    second = await make_org(db_async, "Twin Shop")
    second.slug = "twin-second"
    await db_async.commit()
    await _ask(async_client, guest, "Twin Shop")
    await _ask(async_client, guest, "twin-first")
    matched = await db_async.scalars(
        select(JoinRequest.organisation_id)
        .where(JoinRequest.user_id == guest.id)
        .order_by(JoinRequest.created_at)
    )
    assert matched.all() == [None, first.id]


async def _matched(db: AsyncSession, guest: User) -> list[str | None]:
    rows = await db.scalars(
        select(JoinRequest.organisation_id)
        .where(JoinRequest.user_id == guest.id)
        .order_by(JoinRequest.created_at)
    )
    return list(rows.all())


async def test_a_look_alike_gets_no_requests_meant_for_the_real_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    """Anybody can make an organisation and choose its code. The real one has another
    code, so its full name as a code is free."""
    owner, stranger = await make_user(db_async), await make_user(db_async)
    guest = await make_user(db_async)
    real = await make_org(
        db_async, "Harbour Authority", members=((owner, MembershipRole.OWNER),)
    )
    real.slug = "hba"
    fake = await support.make_org(
        db_async, "Party Nights", members=((stranger, MembershipRole.OWNER),)
    )
    fake.slug = "harbour-authority"
    await db_async.commit()

    await _ask(async_client, guest, "Harbour Authority")

    assert await _matched(db_async, guest) == [real.id]
    assert await _mails(db_async, stranger) == []
    assert len(await _mails(db_async, owner)) == 1


async def test_a_name_and_a_code_of_two_verified_organisations_match_nobody(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    members = ((owner, MembershipRole.OWNER),)
    named = await make_org(db_async, "Lagoon Works", members=members)
    named.slug = "lw"
    coded = await make_org(db_async, "Something Else", members=members)
    coded.slug = "lagoon-works"
    await db_async.commit()

    await _ask(async_client, guest, "Lagoon Works")
    await _ask(async_client, guest, "lw")

    assert await _matched(db_async, guest) == [None, named.id]


async def test_an_organisation_that_is_not_verified_is_not_found(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    await support.make_org(
        db_async, "New Here", members=((owner, MembershipRole.OWNER),)
    )

    assert (await _ask(async_client, guest, "New Here")).status_code == 200

    assert await _matched(db_async, guest) == [None]
    assert await _mails(db_async, owner) == []


async def test_accepting_gives_what_every_member_gets(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    """The same as an invitation: the answer page says so."""
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Shared Notes",
        members=((owner, MembershipRole.OWNER),),
        apps=("contacts",),
    )
    request_id = (await _ask(async_client, guest, "Shared Notes")).json()["id"]

    done = await _decide(async_client, owner, org.id, request_id, True)

    assert done.status_code == 204, done.text
    given = await db_async.scalars(
        select(MembershipGrant.role_key)
        .join(Membership, Membership.id == MembershipGrant.membership_id)
        .where(Membership.organisation_id == org.id, Membership.user_id == guest.id)
    )
    assert given.all() == ["contacts-member"]


async def test_an_unverified_address_cannot_ask(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    guest = await make_user(db_async, verified=False)
    assert (await _ask(async_client, guest, "Any Co")).status_code == 403


async def test_asking_twice_is_one_request_and_five_is_the_limit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    guest = await make_user(db_async)
    first = await _ask(async_client, guest, "Shop 1")
    assert (await _ask(async_client, guest, "shop-1")).json() == first.json()
    for n in range(2, 6):
        assert (await _ask(async_client, guest, f"Shop {n}")).status_code == 200
    full = await _ask(async_client, guest, "Shop 6")
    assert full.status_code == 409
    assert full.json()["code"] == "TOO_MANY_JOIN_REQUESTS"

    gone = await async_client.delete(
        f"{MINE}/{first.json()['id']}", headers=headers_for(guest)
    )
    assert gone.status_code == 204
    assert (await _ask(async_client, guest, "Shop 6")).status_code == 200


async def test_asking_again_after_a_no_sends_no_second_email(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(db_async, "Quiet Co", members=((owner, MembershipRole.OWNER),))
    first = (await _ask(async_client, guest, "Quiet Co")).json()["id"]
    assert (await _decide(async_client, owner, org.id, first, False)).status_code == 204
    assert await _role(db_async, org.id, guest) is None
    mine = (await async_client.get(MINE, headers=headers_for(guest))).json()
    assert [m["status"] for m in mine] == ["declined"]

    await _ask(async_client, guest, "Quiet Co")
    assert len(await _mails(db_async, owner)) == 1
    await db_async.execute(
        update(JoinRequest)
        .where(JoinRequest.user_id == guest.id)
        .values(created_at=utc_now() - timedelta(days=8), status="declined")
    )
    await db_async.commit()
    await _ask(async_client, guest, "Quiet Co")
    assert len(await _mails(db_async, owner)) == 2


async def test_a_no_never_says_whether_the_organisation_exists(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    """The code of a real organisation and a made-up name get the same "no", in the
    person's own words, and one "no" leaves their other guesses as they were."""
    admin = await _mfa_superuser(db_async)
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async, "Hidden Name Limited", members=((owner, MembershipRole.OWNER),)
    )
    org.slug = "hnl"
    await db_async.commit()
    code = (await _ask(async_client, guest, org.slug)).json()["id"]
    await _ask(async_client, guest, "Hidden Name Limited")
    lost = (await _ask(async_client, guest, "made-up")).json()["id"]
    assert (await _decide(async_client, owner, org.id, code, False)).status_code == 204
    refused = await async_client.post(
        f"{ADMIN}/{lost}/decision",
        json={"accept": False},
        headers=admin.__dict__["mfa_headers"],
    )
    assert refused.status_code == 204

    real, made_up = await _mails(db_async, guest)
    assert real.subject == made_up.subject
    assert "Hidden Name" not in str(real.props)
    assert str(real.props).replace(org.slug, "made-up") == str(made_up.props)
    mine = (await async_client.get(MINE, headers=headers_for(guest))).json()
    assert {m["typed_name"]: m["status"] for m in mine} == {
        org.slug: "declined",
        "Hidden Name Limited": "pending",
        "made-up": "declined",
    }


async def test_many_accounts_cannot_flood_one_organisation(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(join_requests, "MAX_MAILS_A_DAY", 2)
    owner = await make_user(db_async)
    org = await make_org(db_async, "Busy Co", members=((owner, MembershipRole.OWNER),))
    for _ in range(3):
        guest = await make_user(db_async)
        assert (await _ask(async_client, guest, "Busy Co")).status_code == 200
    assert len(await _mails(db_async, owner)) == 2
    # The third one is not lost: it waits in the list.
    rows = (
        await async_client.get(_to(org.id), headers=headers_for(owner, org.id))
    ).json()
    assert len(rows) == 3
    await db_async.execute(
        update(JoinRequest)
        .where(JoinRequest.organisation_id == org.id)
        .values(created_at=utc_now() - timedelta(days=2))
    )
    await db_async.execute(
        update(OutboundEmail)
        .where(OutboundEmail.organisation_id == org.id)
        .values(created_at=utc_now() - timedelta(days=2))
    )
    await db_async.commit()
    await _ask(async_client, await make_user(db_async), "Busy Co")
    assert len(await _mails(db_async, owner)) == 3


async def test_requests_at_the_same_moment_keep_to_the_limit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(join_requests, "MAX_MAILS_A_DAY", 2)
    owner = await make_user(db_async)
    await make_org(db_async, "Rush Co", members=((owner, MembershipRole.OWNER),))
    guests = [await make_user(db_async) for _ in range(8)]
    answers = await asyncio.gather(
        *(_ask(async_client, guest, "Rush Co") for guest in guests)
    )
    assert [answer.status_code for answer in answers] == [200] * 8
    assert len(await _mails(db_async, owner)) == 2


async def test_one_person_cannot_use_up_the_emails_of_a_day(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(join_requests, "MAX_MAILS_A_DAY", 2)
    owner, guest = await make_user(db_async), await make_user(db_async)
    await make_org(db_async, "Quiet Co", members=((owner, MembershipRole.OWNER),))
    for _ in range(3):
        asked = (await _ask(async_client, guest, "Quiet Co")).json()["id"]
        gone = await async_client.delete(f"{MINE}/{asked}", headers=headers_for(guest))
        assert gone.status_code == 204
    assert len(await _mails(db_async, owner)) == 1
    await _ask(async_client, await make_user(db_async), "Quiet Co")
    assert len(await _mails(db_async, owner)) == 2


async def test_a_request_without_an_email_leaves_the_limit_to_others(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(join_requests, "MAX_MAILS_A_DAY", 2)
    # Two people answer: one request is still one of the two for today.
    owner, second = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Open Co",
        members=((owner, MembershipRole.OWNER), (second, MembershipRole.ADMIN)),
    )
    guests = [await make_user(db_async) for _ in range(2)]
    for guest in guests:
        asked = (await _ask(async_client, guest, "Open Co")).json()["id"]
        await async_client.delete(f"{MINE}/{asked}", headers=headers_for(guest))
    assert len(await _mails(db_async, owner)) == 2
    assert len(await _mails(db_async, second)) == 2

    two_days_ago = utc_now() - timedelta(days=2)
    for table in (JoinRequest, OutboundEmail):
        await db_async.execute(
            update(table)
            .where(table.organisation_id == org.id)
            .values(created_at=two_days_ago)
        )
    await db_async.commit()
    # The same people again: within a week they send nothing, and so count for nothing.
    for guest in guests:
        await _ask(async_client, guest, "Open Co")
    assert len(await _mails(db_async, owner)) == 2
    await _ask(async_client, await make_user(db_async), "Open Co")
    assert len(await _mails(db_async, owner)) == 3


async def test_a_name_never_reaches_the_subject_line(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    guest.first_name, guest.last_name = "Win at", "prizes.example"
    await db_async.commit()
    await make_org(db_async, "Calm Co", members=((owner, MembershipRole.OWNER),))
    await _ask(async_client, guest, "Calm Co")
    [mail] = await _mails(db_async, owner)
    assert "prizes.example" not in mail.subject
    assert mail.props["title"] == mail.subject


async def test_guessing_names_stops_after_ten_an_hour(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(limiter, "enabled", True)
    guest = await make_user(db_async)
    await make_org(db_async, "Guess Me")
    names = ["Guess Me", *(f"Guess {n}" for n in range(10))]
    codes = [(await _ask(async_client, guest, name)).status_code for name in names]
    # Five open requests are the first limit; a found name counts like any other.
    assert codes == [200] * 5 + [409] * 5 + [429]


async def test_a_member_may_ask_for_an_app_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "App Co",
        members=((owner, MembershipRole.OWNER), (guest, MembershipRole.ADMIN)),
    )
    assert (await _ask(async_client, guest, "App Co")).status_code == 409
    asked = await _ask(async_client, guest, "App Co", "bus")
    assert asked.status_code == 200
    (row,) = (
        await async_client.get(_to(org.id), headers=headers_for(owner, org.id))
    ).json()
    assert row["already_member"] is True
    assert row["app_label"]
    done = await _decide(async_client, owner, org.id, row["id"], True)
    assert done.status_code == 204
    # An accepted request never lowers the role somebody already has.
    assert await _role(db_async, org.id, guest) == "admin"


@pytest.mark.parametrize("app", ["hr", "ops", "cap", "gaa-admin"])
async def test_a_yes_for_a_staff_app_says_what_is_still_to_do(
    async_client: httpx.AsyncClient, db_async: AsyncSession, app: str
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(db_async, "Desk Co", members=((owner, MembershipRole.OWNER),))
    users = f"{auth_settings.GAA_ADMIN_APP_URL.rstrip('/')}/users"

    assert (await _ask(async_client, guest, "Desk Co", app)).status_code == 200
    (mail,) = await _mails(db_async, owner)
    assert "A yes does not open" in str(mail.props)
    link = None if app == "ops" else users
    assert (users in str(mail.props)) == (link is not None)
    (row,) = (
        await async_client.get(_to(org.id), headers=headers_for(owner, org.id))
    ).json()
    assert row["staff_setup_url"] == link
    note = row["staff_setup_note"]
    assert note == join_requests.staff_setup_note(app)
    assert note in str(mail.props)
    # A self-made account also waits for staff approval, which Add staff gives, and
    # only a platform administrator may place one that has no department.
    assert "a platform administrator must add them with Add staff" in note
    assert ("warning role" in note) == (app == "cap")
    assert ("role in the organisation" in note) == (app == "ops")

    done = await _decide(async_client, owner, org.id, row["id"], True)
    assert done.status_code == 204, done.text
    (answer,) = await _mails(db_async, guest)
    # Access may have been given before "Done", so it never says the app is closed.
    assert "still says no" in str(answer.props)
    assert "not open to you" not in str(answer.props)
    assert ("warning role" in str(answer.props)) == (app == "cap")
    assert ("role in the organisation" in str(answer.props)) == (app == "ops")


def test_the_join_page_knows_the_same_staff_apps():
    page = Path(__file__).parents[5] / "apps/web/account/src/lib/join-app-name.ts"
    if not page.exists():
        missing_dependency("monorepo packages not mounted (API-only container, #4341)")
    words = page.read_text(encoding="utf-8")
    listed = words.split("const STAFF_APPS", 1)[1].split("]);", 1)[0]
    assert set(re.findall(r'"([a-z-]+)"', listed)) == {
        app.key
        for app in apps.all_apps()
        if join_requests.staff_setup_note(app.key) is not None
    }
    for key, extra in join_requests._STAFF_EXTRA.items():
        assert f'"{extra}"' in words, key


@pytest.mark.parametrize("app", [None, "shopkeeper", "barrels-admin", "no-such-app"])
def test_only_staff_apps_have_a_staff_setup_step(app: str | None):
    assert join_requests.staff_setup_url(app) is None


async def test_only_owners_and_admins_of_that_organisation_answer(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, member, stranger, guest = [await make_user(db_async) for _ in range(4)]
    org = await make_org(
        db_async,
        "Gate Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
    )
    other = await make_org(
        db_async, "Other Co", members=((stranger, MembershipRole.OWNER),)
    )
    request_id = (await _ask(async_client, guest, "Gate Co")).json()["id"]

    assert (await async_client.get(_to("org_x"))).status_code == 401
    for actor, org_id, expected in (
        (member, org.id, 403),
        (guest, org.id, 404),
        (stranger, org.id, 404),
        (stranger, other.id, 404),
    ):
        answer = await _decide(async_client, actor, org_id, request_id, True)
        assert answer.status_code == expected
    # The path and the header must name the same organisation.
    mixed = await async_client.post(
        f"{_to(org.id)}/{request_id}/decision",
        json={"accept": True},
        headers=headers_for(stranger, other.id),
    )
    assert mixed.status_code == 404
    listed = await async_client.get(
        _to(other.id), headers=headers_for(stranger, other.id)
    )
    assert listed.json() == []
    assert await _role(db_async, org.id, guest) is None
    # Somebody else's request cannot be cancelled either.
    cancelled = await async_client.delete(
        f"{MINE}/{request_id}", headers=headers_for(stranger)
    )
    assert cancelled.status_code == 404


async def test_a_removed_member_comes_back_as_a_plain_member(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Back Co",
        members=((owner, MembershipRole.OWNER), (guest, MembershipRole.ADMIN)),
    )
    await db_async.execute(
        update(Membership)
        .where(Membership.user_id == guest.id)
        .values(status=MembershipStatus.REMOVED.value)
    )
    await db_async.commit()
    request_id = (await _ask(async_client, guest, "Back Co")).json()["id"]
    await _decide(async_client, owner, org.id, request_id, True)
    assert await _role(db_async, org.id, guest) == "member"


async def test_no_paid_login_left_keeps_the_request_open(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(db_async, "Full Co", members=((owner, MembershipRole.OWNER),))

    async def full(*_args: object) -> None:
        raise AppException("No login left", 402)

    monkeypatch.setitem(product_hooks._invitation_guards, "test", full)
    request_id = (await _ask(async_client, guest, "Full Co")).json()["id"]
    answer = await _decide(async_client, owner, org.id, request_id, True)
    assert answer.status_code == 402
    await db_async.rollback()
    assert await _role(db_async, org.id, guest) is None
    assert (
        await db_async.scalar(
            select(JoinRequest.status).where(JoinRequest.id == request_id)
        )
        == "pending"
    )


async def test_barrels_answers_where_nobody_else_can(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    admin, guest = await _mfa_superuser(db_async), await make_user(db_async)
    org = await make_org(db_async, "Headless Authority")
    asked = (await _ask(async_client, guest, "Headless Authority", "bus")).json()["id"]
    lost = (await _ask(async_client, guest, "Nobody Knows It")).json()["id"]
    mail = (await _mails(db_async, admin))[-1]
    assert "asks to join" in mail.subject
    # They are not members, so the account app would show them nothing.
    assert f"{auth_settings.BARRELS_ADMIN_APP_URL}/organisations" in str(mail.props)
    assert auth_settings.ACCOUNT_APP_URL not in str(mail.props)
    assert "you manage" not in str(mail.props)
    assert "has no active owner or administrator" in str(mail.props)

    refused = await async_client.get(ADMIN, headers=headers_for(guest))
    assert refused.status_code == 403
    headers = admin.__dict__["mfa_headers"]
    rows = {
        r["id"]: r
        for r in (await async_client.get(ADMIN, headers=headers)).json()
        if r["user_id"] == str(guest.id)
    }
    assert rows[asked]["organisation"]["id"] == org.id
    assert rows[lost]["organisation"] is None
    assert rows[lost]["typed_name"] == "Nobody Knows It"

    async def answer(request_id: str, accept: bool) -> int:
        url = f"{ADMIN}/{request_id}/decision"
        sent = await async_client.post(url, json={"accept": accept}, headers=headers)
        return sent.status_code

    assert await answer(lost, True) == 409
    assert await answer(lost, False) == 204
    assert await answer(asked, True) == 204
    assert await _role(db_async, org.id, guest) == "member"
    # A "no" to a name that matched nothing is in the history too, without the words.
    entry = await db_async.scalar(
        select(AuditEntry).where(AuditEntry.record_id == lost)
    )
    assert entry is not None
    assert (entry.action, entry.actor_user_id) == ("decline", admin.id)
    assert entry.organisation_id is None
    assert "Nobody Knows It" not in str(entry.changes)


async def test_the_history_holds_ids_and_not_the_words(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(db_async, "Audit Co", members=((owner, MembershipRole.OWNER),))
    request_id = (await _ask(async_client, guest, "AUDIT co")).json()["id"]
    await _decide(async_client, owner, org.id, request_id, False)
    entry = await db_async.scalar(
        select(AuditEntry).where(AuditEntry.record_id == request_id)
    )
    assert entry is not None
    assert entry.action == "decline"
    assert "AUDIT co" not in str(entry.changes)
    assert guest.email not in str(entry.changes)


async def test_the_account_app_asks_and_answers_and_another_app_cannot(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    await seed_permissions_and_roles_async(db_async)
    owner, guest = await make_user(db_async), await make_user(db_async)
    org = await make_org(db_async, "Door Co", members=((owner, MembershipRole.OWNER),))

    async def session_headers(user: User, app: str) -> dict[str, str]:
        _, secret = await auth_service.create_session(
            session=db_async, user=user, app_name=app
        )
        joined = await async_client.post(
            f"/api/v1/auth/account/apps/{app}/join", json={"session_token": secret}
        )
        assert app != "account" or joined.status_code == 200, joined.text
        return await _direct_token(db_async, secret, app)

    asking = await session_headers(guest, "account")
    asked = await async_client.post(
        MINE, json={"organisation": "Door Co"}, headers=asking
    )
    assert asked.status_code == 200, asked.text
    answering = {
        **await session_headers(owner, "account"),
        "X-Barrels-Organisation": org.id,
    }
    assert len((await async_client.get(_to(org.id), headers=answering)).json()) == 1

    other = await session_headers(owner, "events")
    other["X-Barrels-Organisation"] = org.id
    assert (await async_client.get(_to(org.id), headers=other)).status_code == 401
    assert (await async_client.get(MINE, headers=other)).status_code == 401


async def test_old_requests_are_deleted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    guest, other = await make_user(db_async), await make_user(db_async)
    await _ask(async_client, guest, "Long Ago Co")
    await db_async.execute(
        update(JoinRequest)
        .where(JoinRequest.user_id == guest.id)
        .values(updated_at=utc_now() - join_requests.KEEP_FOR - timedelta(days=1))
    )
    await db_async.commit()
    assert (await async_client.get(MINE, headers=headers_for(guest))).json() == []
    await _ask(async_client, other, "Something Else")
    left = await db_async.scalar(
        select(func.count()).where(JoinRequest.user_id == guest.id)
    )
    assert left == 0


async def test_the_nightly_purge_deletes_old_requests_when_nobody_asks(
    async_client: httpx.AsyncClient, db_async: AsyncSession
):
    old, new = await make_user(db_async), await make_user(db_async)
    for guest in (old, new):
        await _ask(async_client, guest, "Forgotten Co")
    await db_async.execute(
        update(JoinRequest)
        .where(JoinRequest.user_id == old.id)
        .values(updated_at=utc_now() - join_requests.KEEP_FOR - timedelta(days=1))
    )
    await db_async.commit()
    result = await retention.purge_expired(session=db_async)
    assert result.join_requests == 1
    left = await db_async.scalars(
        select(JoinRequest.user_id).where(JoinRequest.user_id.in_((old.id, new.id)))
    )
    assert left.all() == [new.id]
