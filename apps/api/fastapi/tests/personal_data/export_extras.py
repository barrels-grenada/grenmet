"""What the export needs on top of ``seed_person``: the places the deletion does not read.

``seed_person`` marks every column that can hold a value about a person. The export also
holds rows that keep only ids and dates (RSVPs, tickets, check-ins), names of things
(the event, the business) and the links to another person (a connection, a block, a gift).
``seed_extras`` adds those, each with the person's mark in the name of the thing, and
fills every secret with its own mark so a case can look for it. The other person is in the
same conversation and group with words of their own, blocked the person and reported them.
"""

import uuid
from dataclasses import dataclass, field
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import (
    AppConnection,
    AppFieldGrant,
    Role,
    TermsAcceptance,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.models import Session as LoginSession
from src.auth.modern_models import AuthChallenge
from src.auth.passkeys.models import PasskeyCredential
from src.bookings.models import (
    Booking,
    BookingAddOn,
    Customer,
    Provider,
    Service,
    WaitlistEntry,
)
from src.events.models import (
    Admission,
    Announcement,
    Block,
    Connection,
    Follow,
    Group,
    GroupMember,
    Listing,
    MemberProfile,
    Message,
    Order,
    Organiser,
    OrganiserMember,
    Report,
    Rsvp,
    SavedListing,
    Suggestion,
    Thread,
    ThreadParticipant,
    Ticket,
    TicketTier,
)
from src.notifications.models import Notification, NotificationPreference
from src.organisations.models import ApiKey, PlatformOrganisation
from src.rewards.models import Entry, FlagReason, Program, ReviewFlag
from src.rewards_gamification.models import (
    AchievementAward,
    AchievementDefinition,
    CheckIn,
    Venue,
)
from src.rewards_social.models import Gift
from src.storage.models import OrgUpload
from src.utils.datetime import utc_now
from tests.factories import make_department
from tests.personal_data.people import Person


@dataclass
class Extras:
    #: "table.column" -> value, for the extra places (they are exported).
    places: dict[str, str] = field(default_factory=dict)
    #: Every secret, each its own mark. None may be in the file.
    secrets: set[str] = field(default_factory=set)
    #: Values the file names as "not in it" (an organisation's own records, an ended
    #: sign-in, a report about the person). None may be in the file.
    kept_out: set[str] = field(default_factory=set)


def _short(mark: str, place: str, limit: int | None) -> str:
    value = f"{mark}.{place}"
    return value if limit is None or len(value) <= limit else mark[:limit]


async def seed_extras(session: AsyncSession, person: Person, other: Person) -> Extras:
    mark = person.mark
    out = Extras()

    def text(place: str, limit: int | None = None) -> str:
        value = _short(mark, place, limit)
        out.places[place] = value
        return value

    def kept(place: str, limit: int | None = None) -> str:
        value = _short(mark, place, limit)
        out.kept_out.add(value)
        return value

    def secret(what: str) -> str:
        value = f"secret{uuid.uuid4().hex[:12]}{what}"
        out.secrets.add(value)
        return value

    user_id = person.user_id
    user = await session.get(User, user_id)
    assert user is not None
    now = utc_now()
    org_id = person.organisation_id

    # Secrets on the account and in the sign-in tables.
    user.hashed_password = secret("password")
    user.totp_secret = secret("totp")
    user.mfa_recovery_hashes = [secret("recovery")]
    user.known_device_keys = [secret("device")]
    row = await session.scalar(
        select(LoginSession).where(LoginSession.user_id == user_id)
    )
    assert row is not None
    row.session_token = secret("sessiontoken")
    for challenge in await session.scalars(
        select(AuthChallenge).where(AuthChallenge.user_id == user_id)
    ):
        challenge.token_hash = secret("challenge").ljust(64, "0")
    passkey = await session.scalar(
        select(PasskeyCredential).where(PasskeyCredential.user_id == user_id)
    )
    assert passkey is not None
    passkey.public_key = secret("publickey").encode()
    passkey.credential_id = secret("credential").encode()
    passkey.user_handle = secret("handle").encode()

    # Agreements, apps, roles.
    session.add(
        TermsAcceptance(
            user_id=user_id,
            terms_version=text("terms_acceptance.terms_version", 20),
            privacy_version=text("terms_acceptance.privacy_version", 20),
            source="signup",
        )
    )
    connection = AppConnection(
        user_id=user_id,
        app_key=text("app_connection.app_key", 64),
        source="account",
        consent_fields="photo",
        consented_at=now,
    )
    session.add(connection)
    await session.flush()
    session.add(AppFieldGrant(connection_id=connection.id, field="photo"))
    department = await make_department(session)
    role = Role(name=text("role.name", 100))
    session.add(role)
    await session.flush()
    session.add(
        UserRoleAssignment(
            organisation_id=department.organisation_id,
            user_id=user_id,
            role_id=role.id,
            department_id=department.id,
        )
    )
    plain_role = Role(name=text("role.plain", 100))
    session.add(plain_role)
    await session.flush()
    session.add(UserRoleLink(user_id=user_id, role_id=plain_role.id))
    session.add(
        LoginSession(
            session_token=secret("endedsession"),
            expires_at=now + timedelta(days=1),
            user_id=user_id,
            user_agent=kept("session.ended", 500),
            revoked_at=now,
        )
    )
    long_ago = now - timedelta(days=400)
    for place, started, last_used in (
        ("session.idle", now - timedelta(days=1), long_ago),
        ("session.too_long", long_ago, now),
    ):
        session.add(
            LoginSession(
                session_token=secret(place),
                expires_at=now + timedelta(days=30),
                user_id=user_id,
                user_agent=kept(place, 500),
                signed_in_at=started,
                last_used_at=last_used,
            )
        )
    session.add(
        NotificationPreference(
            user_id=user_id,
            event_key=text("notification_preference.event_key", 80),
            email_enabled=False,
        )
    )

    # The organisation, its key and an upload.
    organisation = await session.get(PlatformOrganisation, org_id)
    assert organisation is not None
    organisation.name = text("organisation.name", 255)
    session.add(
        ApiKey(
            id=f"key_{uuid.uuid4().hex[:12]}",
            organisation_id=org_id,
            name=kept("api_key.name", 120),
            key_prefix="pfx12345",
            key_hash=secret("apikey").ljust(64, "0"),
            scopes=["bookings.read"],
            created_by_user_id=user_id,
        )
    )
    session.add(
        OrgUpload(
            organisation_id=org_id,
            app="bookings",
            purpose=kept("upload.purpose", 60),
            object_key=f"uploads/{uuid.uuid4().hex}",
            content_type="image/png",
            size_bytes=10,
            status="complete",
            created_by_user_id=user_id,
            expires_at=now + timedelta(days=1),
        )
    )

    # Bookings: the service, a waitlist entry, a provider row.
    service = (
        await session.scalars(select(Service).where(Service.organisation_id == org_id))
    ).one()
    service.name = text("service.name", 120)
    booking = (
        await session.scalars(select(Booking).where(Booking.organisation_id == org_id))
    ).one()
    booking.price_minor = 4500
    booking.deposit_to_business_minor = 1500
    customer = await session.get(Customer, booking.customer_id)
    assert customer is not None
    session.add(
        BookingAddOn(
            booking_id=booking.id,
            organisation_id=org_id,
            service_id=service.id,
            name=text("booking_add_on.name", 120),
            duration_min=15,
            price_minor=500,
        )
    )
    session.add(
        WaitlistEntry(
            organisation_id=org_id,
            service_id=service.id,
            contact_id=customer.contact_id,
            wanted_on=date(2027, 2, 3),
            window_from=540,
            window_to=720,
            expires_at=now + timedelta(days=5),
        )
    )
    provider = (
        await session.scalars(
            select(Provider).where(Provider.organisation_id == org_id)
        )
    ).one()
    provider.user_id = user_id

    # Events: the person's links, and the links to the other person.
    profile = await session.get(MemberProfile, user_id)
    assert profile is not None
    profile.interests = [text("events.member_profiles.interests")]
    suggestion = (
        await session.scalars(
            select(Suggestion).where(Suggestion.submitted_by == user_id)
        )
    ).one()
    suggestion.start_time = text("events.suggestions.start_time")
    suggestion.source = text("events.suggestions.source")
    session.add(
        Notification(
            recipient_user_id=user_id, event_key="quiet.only", title="x", in_bell=False
        )
    )
    organiser = Organiser(slug=f"o-{uuid.uuid4().hex[:8]}", name=text("organiser.name"))
    group = Group(
        slug=f"g-{uuid.uuid4().hex[:8]}",
        name=text("group.name"),
        category="music",
        parish="st-george",
    )
    session.add_all([organiser, group])
    await session.flush()
    listing = Listing(
        slug=f"l-{uuid.uuid4().hex[:8]}",
        title=text("listing.title"),
        parish="st-george",
        venue="Hall",
        starts_at=now + timedelta(days=9),
        ends_at=now + timedelta(days=9, hours=2),
        admission="free",
        organiser_id=organiser.id,
    )
    session.add(listing)
    await session.flush()
    tier = TicketTier(
        listing_id=listing.id, name=text("ticket_tier.name"), price_minor=2500
    )
    session.add(tier)
    await session.flush()
    order = Order(
        listing_id=listing.id,
        user_id=user_id,
        total_minor=5000,
        currency="XCD",
        paid_at=now,
    )
    session.add(order)
    await session.flush()
    ticket = Ticket(
        order_id=order.id,
        listing_id=listing.id,
        tier_id=tier.id,
        user_id=user_id,
        code=secret("ticketcode"),
    )
    session.add(ticket)
    await session.flush()
    session.add(
        Admission(
            ticket_id=ticket.id,
            listing_id=listing.id,
            admitted_by=other.user_id,
            admitted_at=now,
        )
    )
    thread = Thread(kind="direct", direct_key=f"{user_id}:{other.user_id}")
    session.add_all(
        [
            Rsvp(listing_id=listing.id, user_id=user_id),
            SavedListing(listing_id=listing.id, user_id=user_id),
            Follow(organiser_id=organiser.id, user_id=user_id),
            OrganiserMember(organiser_id=organiser.id, user_id=user_id),
            GroupMember(group_id=group.id, user_id=user_id),
            Block(blocker_id=user_id, blocked_id=other.user_id),
            Connection(
                requester_id=user_id, addressee_id=other.user_id, status="accepted"
            ),
            thread,
        ]
    )
    await session.flush()
    session.add_all(
        [
            ThreadParticipant(thread_id=thread.id, user_id=user_id),
            ThreadParticipant(thread_id=thread.id, user_id=other.user_id),
            Message(
                thread_id=thread.id, author_id=user_id, body=text("message.to_other")
            ),
            Message(
                thread_id=thread.id,
                author_id=other.user_id,
                body=f"{other.mark} wrote back",
            ),
            Announcement(
                group_id=group.id,
                author_id=other.user_id,
                body=f"{other.mark} told the group",
            ),
            Block(blocker_id=other.user_id, blocked_id=user_id),
            Report(
                reporter_id=other.user_id,
                subject_type="profile",
                subject_id=str(user_id),
                reason=kept("report.about_the_person"),
            ),
            ReviewFlag(
                account_id=user_id,
                reason=FlagReason.VELOCITY.value,
                detail=kept("review_flag.detail"),
            ),
        ]
    )

    # Rewards: a card, a ledger entry, a check-in, an achievement, a gift to the other.
    program = Program(
        organisation_id=org_id,
        name=text("program.name", 120),
        stamps_required=5,
        reward_description="A free coffee",
        qualifying_source_type="booking",
    )
    venue = Venue(
        organisation_id=org_id,
        name=text("venue.name", 120),
        secret_encrypted=secret("venue"),
    )
    definition = AchievementDefinition(
        key=f"k-{uuid.uuid4().hex[:8]}",
        name=text("achievement_definition.name", 120),
        rule_type="streak_days",
    )
    session.add_all([program, venue, definition])
    await session.flush()
    check_in = CheckIn(user_id=user_id, venue_id=venue.id, local_date=date(2027, 1, 5))
    session.add_all(
        [
            Entry(
                account_id=user_id,
                organisation_id=org_id,
                program_id=program.id,
                kind="earn",
                amount=1,
                status="confirmed",
                reason=text("rewards.entry.reason"),
                transaction_ref=f"t-{uuid.uuid4().hex}",
            ),
            AchievementAward(user_id=user_id, definition_id=definition.id),
            check_in,
        ]
    )
    await session.flush()
    session.add(
        Gift(
            from_user_id=user_id,
            to_user_id=other.user_id,
            check_in_id=check_in.id,
            venue_id=venue.id,
        )
    )
    await session.commit()
    return out
