"""One person with a random mark in every value the main database can hold about them.

``seed_person`` is the one place that says where a person's values go; the case in
``test_deletion_leaves_nothing.py`` deletes the person and looks at every table, and
``test_personal_data_guard.py`` checks that every table declared as ``person`` got a
mark here. A new place for a person's data is added here, to the deletion and to the
export.
"""

import itertools
import uuid
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from sqlalchemy import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.audit.service import stage_entry
from src.auth.models import (
    AccessReview,
    HeldUsername,
    SuperuserInvitation,
    Title,
    User,
    UserImage,
    UsernameRename,
)
from src.auth.models import Session as LoginSession
from src.auth.modern_models import AuthChallenge, ExternalIdentity
from src.auth.passkeys.models import PasskeyCredential
from src.bookings.models import (
    Booking,
    BookingEvent,
    Customer,
    CustomerNoteVersion,
    Provider,
    Service,
)
from src.contact_forms.models import ContactDataRequest, ContactMessage
from src.contacts.models import Contact, ContactConsent
from src.events.models import (
    Announcement,
    Group,
    Listing,
    MemberProfile,
    Message,
    Order,
    Organiser,
    Report,
    Suggestion,
    Thread,
    ThreadParticipant,
)
from src.hr.documents.models import EmployeeDocument
from src.hr.leave.models import LeaveRequest
from src.hr.models import Gender, UserAddress, UserProfile
from src.hr.parking.models import ParkingPermit
from src.hr.read_sign.models import (
    ReadSignDocument,
    ReadSignReceipt,
    ReadSignVersion,
)
from src.hr.signatures.models import SavedSignature, SignedDocument
from src.hr.workflow.models import WorkflowInstance, WorkflowTemplate
from src.idempotency import IdempotencyKey
from src.inspections.models import Inspection, Template, TemplateVersion
from src.notifications import notices, outbox_handlers
from src.notifications.models import EmailSuppression, Notification, OutboundEmail
from src.organisations.models import (
    Invitation,
    JoinRequest,
    Membership,
    PlatformOrganisation,
    new_invitation_id,
    new_join_request_id,
    new_membership_id,
)
from src.outbox import Outbox
from src.passes.models import AccessPass
from src.push.models import StaffDevice
from src.requests.models import FoundItem, RequestEvent, SenderRequest
from src.rewards_social.models import LeaderboardOptIn
from src.staff.models import EmploymentRecord
from src.stores import notifications as stores_notifications
from src.stores.models import Requisition
from src.subscriptions.models import ListSubscription
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email, hash_email_variant
from tests.factories import make_department, make_user

PICTURE = bytes(range(16)) * 4
_COUNTER = itertools.count(1)


@dataclass
class Person:
    mark: str
    user_id: uuid.UUID
    email: str
    organisation_id: str
    contact_id: str
    #: "table.column" -> the value put there. Where a value cannot carry the mark (a
    #: phone number, a date, a network address), the value itself is unique to this
    #: person and stands in for it. A column that has several places shows as
    #: "table.column[kind]".
    places: dict[str, str] = field(default_factory=dict)

    @property
    def needles(self) -> set[str]:
        """Everything a search must look for: the mark and each fixed-form value."""
        return {self.mark} | {v for v in self.places.values() if self.mark not in v}


class Marker:
    """Makes marked values and remembers the place of each."""

    def __init__(self, mark: str) -> None:
        self.mark = mark
        self.places: dict[str, str] = {}
        self._n = next(_COUNTER)

    def text(self, place: str, *, limit: int | None = None) -> str:
        """``<mark>.<table>.<column>``; cut to the mark when the column is narrow."""
        value = f"{self.mark}.{place}"
        if limit is not None and len(value) > limit:
            value = self.mark[:limit]
        self.places[place] = value
        return value

    def phone(self, place: str) -> str:
        value = f"+1473555{self._n:02d}{len(self.places) % 100:02d}"
        self.places[place] = value
        return value

    def day(self, place: str) -> date:
        value = date(1940, 1, 1) + timedelta(days=self._n * 397 + len(self.places) * 31)
        self.places[place] = value.isoformat()
        return value

    def address(self, place: str) -> str:
        value = f"203.0.{self._n}.{len(self.places) % 250 + 1}"
        self.places[place] = value
        return value

    def note(self, place: str, value: str) -> str:
        self.places[place] = value
        return value


def new_mark() -> str:
    return "mark" + uuid.uuid4().hex[:12]


def _audit(
    entity_type: str,
    entity_id: str,
    record_type: str,
    changes: list[dict[str, Any]],
) -> AuditEntry:
    return AuditEntry(
        entity_type=entity_type,
        entity_id=entity_id,
        record_type=record_type,
        record_id=entity_id,
        action="updated",
        changes=changes,
    )


def _change(field_name: str, new: str, old: str | None = None) -> dict[str, Any]:
    return {"field": field_name, "old": old, "new": new, "sensitive": True}


async def _notices_of_others(
    session: AsyncSession, m: Marker, user: User, department_id: str
) -> None:
    """What colleagues got that names the person: a request to approve, a requisition, and
    a notice that the person wrote to them."""
    colleague = await make_user(session)
    template = WorkflowTemplate(
        department_id=department_id, workflow_type="LEAVE_REQUEST", name="Leave"
    )
    requisition = Requisition(
        organisation_id="gaa",
        department_id=department_id,
        requester_user_id=user.id,
        status="SUBMITTED",
    )
    session.add_all([template, requisition])
    await session.flush()
    request = WorkflowInstance(
        workflow_template_id=template.id,
        department_id=department_id,
        workflow_type="LEAVE_REQUEST",
        entity_type="leave_request",
        entity_id=uuid.uuid4(),
        requested_by_user_id=user.id,
    )
    session.add(request)
    await session.flush()
    notice_id = str(uuid.uuid4())
    session.add(
        AuditEntry(
            entity_type=notices.AUDIT_ENTITY,
            entity_id=notice_id,
            record_type=notices.AUDIT_ENTITY,
            record_id=notice_id,
            action="create",
            actor_user_id=user.id,
            changes=[],
        )
    )
    name = m.text("notification.body[others]")
    for event_key, entity_type, entity_id, title, body in (
        (
            "workflow.step_escalated",
            request.entity_type,
            str(request.entity_id),
            f"Overdue approval: Leave request for {m.text('notification.title[others]')}",
            f"{name} - Vacation",
        ),
        (
            stores_notifications.SUBMITTED,
            stores_notifications.ENTITY,
            str(requisition.id),
            "REQ-1 waiting for your approval",
            f"{name} (Stores) submitted a stores requisition.",
        ),
        (
            notices.NOTICE,
            notices.AUDIT_ENTITY,
            notice_id,
            "The gate",
            f"From {name}: The gate is closed.",
        ),
    ):
        session.add(
            Notification(
                recipient_user_id=colleague.id,
                event_key=event_key,
                entity_type=entity_type,
                entity_id=entity_id,
                title=title[:200],
                body=body,
            )
        )


async def _airport_records(
    session: AsyncSession, m: Marker, user_id: uuid.UUID, org_id: str
) -> None:
    """A request for an airport pass, and an inspection the person signed."""
    now = utc_now()
    template = Template(organisation_id=org_id, name="Apron walk", created_by=user_id)
    session.add_all(
        [
            template,
            AccessPass(
                organisation_id=org_id,
                applicant_id=user_id,
                applicant_name=m.text("passes.access_pass.applicant_name"),
                company=m.text("passes.access_pass.company"),
                phone=m.phone("passes.access_pass.phone"),
                note=m.text("passes.access_pass.note"),
                reason=m.text("passes.access_pass.reason"),
                action="new",
                level_code="green",
                level="Green",
                agreed_at=now,
            ),
        ]
    )
    await session.flush()
    version = TemplateVersion(
        organisation_id=org_id, template_id=template.id, number=1, sections=[]
    )
    session.add(version)
    await session.flush()
    session.add(
        Inspection(
            organisation_id=org_id,
            client_key=uuid.uuid4().hex,
            template_id=template.id,
            template_version_id=version.id,
            status="finished",
            started_by=user_id,
            began_at=now,
            finished_by=user_id,
            finished_at=now,
            ended_at=now,
            signature_name=m.text("inspections.inspection.signature_name"),
        )
    )
    await session.flush()


async def seed_person(session: AsyncSession) -> Person:
    mark = new_mark()
    m = Marker(mark)
    email = f"{m.text('user.email')}@example.com"
    user = await make_user(session, email=email)
    user_id = user.id
    uid = str(user_id)
    user.first_name = m.text("user.first_name")
    user.middle_name = m.text("user.middle_name")
    user.last_name = m.text("user.last_name")
    user.preferred_name = m.text("user.preferred_name")
    user.username = m.text("user.username")
    user.phone_e164 = m.phone("user.phone_e164")
    user.contact_phone = m.phone("user.contact_phone")
    user.date_of_birth = m.day("user.date_of_birth")
    user.address_line_1 = m.text("user.address_line_1")
    user.address_line_2 = m.text("user.address_line_2")
    user.address_town = m.text("user.address_town")
    user.title = Title.DR
    user.address_parish = "St George"
    user.known_device_keys = [m.text("user.known_device_keys")]
    await session.commit()

    # Organisation, contact and bookings (a business's record of the person).
    org_id = f"org-{uuid.uuid4().hex[:10]}"
    session.add(
        PlatformOrganisation(
            id=org_id, slug=f"slug-{org_id}", name=f"Studio {org_id}", kind="business"
        )
    )
    await session.flush()
    session.add(
        Membership(
            id=new_membership_id(),
            organisation_id=org_id,
            user_id=user_id,
            role="owner",
        )
    )
    contact = Contact(
        organisation_id=org_id,
        source="test",
        email=m.note("org.contact.email", email),
        email_hash=hash_email(email),
        name=m.text("org.contact.name"),
        phone=m.phone("org.contact.phone"),
        user_id=user_id,
    )
    session.add(contact)
    await session.flush()
    # The link's own history row, as ``contacts.service`` writes it: the download gives the
    # rows of a contact made since then (``contacts.link_history``).
    stage_entry(
        session,
        entity_type="platform_organisation",
        entity_id=org_id,
        record_type="contact",
        record_id=contact.id,
        organisation_id=org_id,
        action="link_account",
        changes=[
            {"field": "account", "old": None, "new": "linked", "sensitive": False}
        ],
    )
    await session.flush()
    session.add(
        ContactConsent(
            contact_id=contact.id,
            organisation_id=org_id,
            purpose="marketing",
            granted=True,
            source=m.text("org.contact_consent.source", limit=40),
        )
    )
    provider = Provider(organisation_id=org_id, name=m.text("bookings.provider.name"))
    service = Service(organisation_id=org_id, name="Service", duration_min=30)
    customer = Customer(
        organisation_id=org_id,
        contact_id=contact.id,
        staff_notes=m.text("bookings.customer.staff_notes"),
    )
    session.add_all([provider, service, customer])
    await session.flush()
    now = utc_now()
    booking = Booking(
        organisation_id=org_id,
        provider_id=provider.id,
        service_id=service.id,
        customer_id=customer.id,
        starts_at=now + timedelta(days=3),
        ends_at=now + timedelta(days=3, minutes=30),
        blocked_from=now + timedelta(days=3),
        blocked_until=now + timedelta(days=3, minutes=30),
        currency="XCD",
        booked_name=m.text("bookings.booking.booked_name", limit=120),
        notes=m.text("bookings.booking.notes"),
        cancel_reason=m.text("bookings.booking.cancel_reason", limit=300),
        deposit_received_reference=m.text(
            "bookings.booking.deposit_received_reference", limit=100
        ),
    )
    session.add(booking)
    await session.flush()
    session.add_all(
        [
            BookingEvent(
                booking_id=booking.id,
                organisation_id=org_id,
                to_status="pending",
                note=m.text("bookings.booking_event.note", limit=300),
            ),
            CustomerNoteVersion(
                organisation_id=org_id,
                customer_id=customer.id,
                staff_notes=m.text("bookings.customer_note_version.staff_notes"),
            ),
        ]
    )

    # Sign-in material.
    session.add(
        LoginSession(
            session_token=f"tok-{uuid.uuid4().hex}",
            expires_at=now + timedelta(days=1),
            user_id=user_id,
            user_agent=m.text("session.user_agent", limit=500),
            app_name=m.text("session.app_name", limit=100),
            ip_address=m.address("session.ip_address"),
        )
    )
    session.add(
        ExternalIdentity(
            provider="google",
            subject=m.text("external_identity.subject"),
            user_id=user_id,
        )
    )
    session.add(
        PasskeyCredential(
            user_id=user_id,
            credential_id=m.note("passkey_credential.credential_id", mark).encode(),
            public_key=b"key",
            sign_count=0,
            backup_eligible=False,
            backup_state=False,
            user_handle=m.note("passkey_credential.user_handle", mark).encode(),
            nickname=m.text("passkey_credential.nickname", limit=60),
            authenticator_name=m.text(
                "passkey_credential.authenticator_name", limit=100
            ),
        )
    )
    session.add(
        UserImage(
            user_id=user_id,
            object_key=f"user-images/{mark}",
            alt_text=m.text("user_image.alt_text", limit=255),
        )
    )
    session.add_all(
        [
            AuthChallenge(
                token_hash=uuid.uuid4().hex.ljust(64, "0"),
                purpose="email",
                user_id=user_id,
                expires_at=now + timedelta(hours=1),
                data={"email": email},
            ),
            # Only the address, no account: link sign-in and newsletter links.
            AuthChallenge(
                token_hash=uuid.uuid4().hex.ljust(64, "0"),
                purpose="link",
                user_id=None,
                expires_at=now + timedelta(hours=1),
                data={"email": email.upper()},
            ),
            AuthChallenge(
                token_hash=uuid.uuid4().hex.ljust(64, "0"),
                purpose="newsletter",
                user_id=None,
                expires_at=now - timedelta(days=30),
                data={"email": f" {email} "},
            ),
        ]
    )
    m.note("auth_challenge.data", email)
    # The sign-up code `email_code_start` makes for an address with no account: no
    # address in the row, only the key; the names the person typed are in `data`.
    from src.auth import app_service
    from src.auth.apps import all_apps

    for app in all_apps():
        session.add(
            AuthChallenge(
                token_hash=app_service._challenge_key(f"code:{app.key}", email),
                purpose=f"code:{app.key}",
                user_id=None,
                expires_at=now + timedelta(minutes=10),
                data={
                    "code": uuid.uuid4().hex,
                    "attempts": 0,
                    "first_name": m.text("auth_challenge.data[code].first_name"),
                    "last_name": m.text("auth_challenge.data[code].last_name"),
                },
            )
        )
    session.add(
        UsernameRename(
            user_id=user_id,
            original_username=m.text("username_rename.original_username"),
            renamed_to=m.text("username_rename.renamed_to"),
        )
    )
    session.add(
        HeldUsername(
            username_lower=m.text("held_username.username_lower").lower(),
            user_id=user_id,
            held_until=now + timedelta(days=30),
        )
    )
    session.add(
        SuperuserInvitation(
            email=m.note("superuser_invitation.email", email),
            token_hash=uuid.uuid4().hex.ljust(64, "0"),
            reason=m.text("superuser_invitation.reason", limit=500),
            expires_at=now + timedelta(days=1),
        )
    )
    # An earlier one that ended: it goes with the daily purge after 90 days.
    session.add(
        SuperuserInvitation(
            email=email,
            token_hash=uuid.uuid4().hex.ljust(64, "0"),
            reason=m.text("superuser_invitation.reason[ended]", limit=500),
            expires_at=now + timedelta(days=1),
            revoked_at=now,
        )
    )

    # An organisation the person asked to join, in their own words.
    session.add(
        JoinRequest(
            id=new_join_request_id(),
            user_id=user_id,
            organisation_id=org_id,
            typed_name=m.text("org.join_request.typed_name", limit=120),
        )
    )

    # Invitations to the person's address: one open, one accepted.
    session.add_all(
        [
            Invitation(
                id=new_invitation_id(),
                organisation_id=org_id,
                email=m.note("org.invitation.email", email),
                role="member",
                token_hash=uuid.uuid4().hex.ljust(64, "0"),
                expires_at=now + timedelta(days=1),
            ),
            Invitation(
                id=new_invitation_id(),
                organisation_id=org_id,
                email=f" {email.upper()} ",
                role="member",
                token_hash=uuid.uuid4().hex.ljust(64, "0"),
                expires_at=now + timedelta(days=1),
                accepted_at=now,
                accepted_by_user_id=user_id,
            ),
        ]
    )

    # Mail, mailing lists, forms.
    await outbox_handlers.enqueue_email(
        session,
        to_email=m.note("platform.outbox.payload", email),
        subject=m.text("outbound_email.subject", limit=300),
        dedupe_key=f"seed:{uuid.uuid4().hex}",
        transactional=True,
        template="card",
        props={"first_name": m.text("outbound_email.props")},
    )
    session.add(
        OutboundEmail(
            to_email=m.note("outbound_email.to_email", email),
            subject=m.text("outbound_email.subject", limit=300),
            props={"name": m.text("outbound_email.props")},
            html=f"<p>{m.text('outbound_email.html')}</p>",
            dedupe_key=m.text("outbound_email.dedupe_key"),
            last_error=m.text("outbound_email.last_error"),
        )
    )
    # A mail that went out: its content is gone, and the key still ends in the address.
    session.add(
        Outbox(
            topic=outbox_handlers.EMAIL_SEND,
            payload={},
            status="done",
            dedupe_key=m.note(
                "platform.outbox.dedupe_key", f"webhook-disabled:{org_id}:1:{email}"
            ),
        )
    )
    session.add(
        ListSubscription(
            list_key="newsletter",
            email=m.note("list_subscription.email", email),
            email_hash=hash_email(email),
            status="confirmed",
            confirmed_at=now,
        )
    )
    session.add(
        StaffDevice(
            user_id=user_id,
            browser_id=user_id,
            endpoint=m.text("staff_push_subscription.endpoint"),
            auth=m.text("staff_push_subscription.auth", limit=255),
            p256dh=m.text("staff_push_subscription.p256dh", limit=255),
        )
    )
    session.add(
        Notification(
            recipient_user_id=user_id,
            event_key="seed",
            title=m.text("notification.title", limit=200),
            body=m.text("notification.body", limit=1000),
        )
    )
    session.add(
        ContactMessage(
            site="gms",
            name=m.text("contact_message.name", limit=120),
            email=m.note("contact_message.email", email),
            subject=m.text("contact_message.subject", limit=200),
            message=m.text("contact_message.message"),
        )
    )
    # A request sent on the public form from the account's address, and the found item
    # that was handed over for it.
    request = SenderRequest(
        organisation_id=org_id,
        site_key="gms",
        request_key=uuid.uuid4(),
        kind="lost_property",
        name=m.text("requests.request.name", limit=120),
        email=m.note("requests.request.email", email),
        sender_hash=hash_email_variant(email),
        phone=m.phone("requests.request.phone"),
        details={"description": m.text("requests.request.details")},
        promised_days=180,
    )
    session.add(request)
    await session.flush()
    session.add_all(
        [
            RequestEvent(
                request_id=request.id,
                organisation_id=org_id,
                action="note",
                text=m.text("requests.request_event.text"),
            ),
            FoundItem(
                organisation_id=org_id,
                category="bag",
                description=m.text("requests.found_item.description", limit=500),
                found_on=date(2026, 1, 2),
                place_found="Gate 2",
                storage_place="Shelf 4",
                state="handed_over",
                request_id=request.id,
                recorded_by=user_id,
                handed_over_to=m.text("requests.found_item.handed_over_to", limit=120),
                disposal_note=m.text("requests.found_item.disposal_note", limit=500),
                released_at=now,
            ),
        ]
    )
    session.add(
        ContactDataRequest(
            site="gms",
            name=m.text("contact_data_request.name", limit=255),
            email=m.note("contact_data_request.email", email),
            organisation=m.text("contact_data_request.organisation", limit=200),
            purpose=m.text("contact_data_request.purpose"),
            parameters=["temperature"],
            stations="MBIA",
            period_start=date(2026, 1, 1),
            period_end=date(2026, 1, 31),
            data_format="csv",
            intended_use="research",
            consent_at=now,
        )
    )
    session.add(
        EmailSuppression(
            email=m.note("email_suppression.email", email), reason="bounce"
        )
    )
    await session.execute(
        insert(IdempotencyKey).values(
            id=uuid.uuid4(),
            scope="seed",
            organisation_id=org_id,
            key=f"k-{uuid.uuid4().hex}",
            request_hash="0" * 64,
            status_code=201,
            response={"name": m.text("platform.idempotency_key.response")},
            expires_at=now + timedelta(hours=20),
            created_at=now,
            updated_at=now,
        )
    )

    # Events.
    session.add(
        MemberProfile(
            user_id=user_id,
            handle=m.text("events.member_profiles.handle"),
            display_name=m.text("events.member_profiles.display_name"),
            headline=m.text("events.member_profiles.headline"),
            bio=m.text("events.member_profiles.bio"),
            interests=[m.text("events.member_profiles.interests")],
            parish="st-george",
        )
    )
    group = Group(
        slug=f"grp-{org_id}", name="Group", category="music", parish="st-george"
    )
    thread = Thread(kind="group")
    organiser = Organiser(slug=f"orgr-{org_id}", name="Organiser")
    session.add_all([group, thread, organiser])
    await session.flush()
    session.add(ThreadParticipant(thread_id=thread.id, user_id=user_id))
    session.add(
        Message(
            thread_id=thread.id,
            author_id=user_id,
            body=m.text("events.messages.body"),
        )
    )
    session.add(
        Announcement(
            group_id=group.id,
            author_id=user_id,
            body=m.text("events.announcements.body"),
        )
    )
    session.add(
        Report(
            reporter_id=user_id,
            subject_type="listing",
            subject_id="1",
            reason=m.text("events.reports.reason"),
        )
    )
    listing = Listing(
        slug=f"lst-{org_id}",
        title="Event",
        parish="st-george",
        venue="Hall",
        starts_at=now + timedelta(days=9),
        ends_at=now + timedelta(days=9, hours=2),
        admission="free",
        organiser_id=organiser.id,
    )
    session.add(listing)
    await session.flush()
    session.add(
        Suggestion(
            title=m.text("events.suggestions.title", limit=200),
            event_date=date(2027, 1, 1),
            venue="Hall",
            category="music",
            parish="st-george",
            submitted_by=user_id,
            notes=m.text("events.suggestions.notes"),
        )
    )
    # An order of a cash sale, with the buyer's name and phone on it.
    session.add(
        Order(
            listing_id=listing.id,
            channel="outlet",
            buyer_name=m.text("events.orders.buyer_name"),
            buyer_phone=m.phone("events.orders.buyer_phone"),
        )
    )

    # Rewards.
    session.add(
        LeaderboardOptIn(
            user_id=user_id,
            scope_kind="organisation",
            scope_id=org_id,
            display_alias=m.text("rewards.leaderboard_opt_in.display_alias", limit=40),
        )
    )

    # HR: an employee whose employment has ended.
    department = await make_department(session)
    session.add(
        EmploymentRecord(
            organisation_id=department.organisation_id,
            user_id=user_id,
            department_id=department.id,
            employee_number=f"E-{org_id}",
            roster_name=m.text("hr.employment_record.roster_name", limit=60),
            end_date=date(2020, 1, 1),
        )
    )
    session.add(
        UserProfile(
            user_id=user_id,
            phone=m.phone("hr.user_profile.phone"),
            date_of_birth=m.day("hr.user_profile.date_of_birth"),
            gender=Gender.FEMALE,
            nationality=m.text("hr.user_profile.nationality", limit=100),
            emergency_contact_name=m.text(
                "hr.user_profile.emergency_contact_name", limit=255
            ),
            emergency_contact_phone=m.phone("hr.user_profile.emergency_contact_phone"),
            emergency_contact_relationship=m.text(
                "hr.user_profile.emergency_contact_relationship", limit=100
            ),
        )
    )
    session.add(
        UserAddress(
            user_id=user_id,
            line_1=m.text("hr.user_address.line_1", limit=255),
            line_2=m.text("hr.user_address.line_2", limit=255),
            city=m.text("hr.user_address.city", limit=100),
            parish="SAINT_GEORGE",
            postal_code=m.text("hr.user_address.postal_code", limit=16),
        )
    )
    session.add(
        SavedSignature(
            user_id=user_id,
            image=PICTURE + m.note("hr.saved_signature.image", mark).encode(),
        )
    )
    session.add(
        LeaveRequest(
            user_id=user_id,
            department_id=department.id,
            leave_type="VACATION",
            start_date=date(2019, 5, 1),
            end_date=date(2019, 5, 3),
            reason=m.text("hr.leave_request.reason", limit=1000),
            contact_phone=m.phone("hr.leave_request.contact_phone"),
            leave_address=m.text("hr.leave_request.leave_address", limit=500),
        )
    )
    session.add(
        ParkingPermit(
            user_id=user_id,
            department_id=department.id,
            submitted_by_user_id=user_id,
            vehicle_registration_no=m.text(
                "hr.parking_permit.vehicle_registration_no", limit=50
            ),
            company_name=m.text("hr.parking_permit.company_name", limit=255),
            phone=m.phone("hr.parking_permit.phone"),
            action_other_detail=m.text(
                "hr.parking_permit.action_other_detail", limit=255
            ),
            received_by=m.note("hr.parking_permit.received_by", user.full_name),
        )
    )
    session.add(
        EmployeeDocument(
            organisation_id=department.organisation_id,
            user_id=user_id,
            title=m.text("hr.employee_document.title", limit=255),
            description=m.text("hr.employee_document.description", limit=2000),
            object_key=m.text("hr.employee_document.object_key", limit=512),
            original_filename=m.text(
                "hr.employee_document.original_filename", limit=255
            ),
            content_type="application/pdf",
            size_bytes=3,
            issuing_authority=m.text(
                "hr.employee_document.issuing_authority", limit=255
            ),
            reference_number=m.text("hr.employee_document.reference_number", limit=120),
        )
    )
    session.add(
        SignedDocument(
            entity_type="leave_request",
            entity_id=uuid.uuid4(),
            signer_id=user_id,
            subject_id=user_id,
            department_id=department.id,
            signer_name=m.text("hr.signed_document.signer_name", limit=255),
            signature_version=uuid.uuid4(),
            snapshot=f'{{"signer_name": "{m.text("hr.signed_document.snapshot")}"}}',
            sha256="0" * 64,
            pdf=m.note("hr.signed_document.pdf", mark).encode(),
        )
    )
    # Read and sign: the employer's own file, confirmed by the person by name.
    file = EmployeeDocument(
        organisation_id=department.organisation_id,
        title="Safety rules",
        object_key=uuid.uuid4().hex,
        original_filename="rules.pdf",
        content_type="application/pdf",
        size_bytes=1,
    )
    paper = ReadSignDocument(
        organisation_id=department.organisation_id,
        title="Safety rules",
        created_by=user_id,
    )
    session.add_all([file, paper])
    await session.flush()
    version = ReadSignVersion(
        document_id=paper.id,
        number=1,
        employee_document_id=file.id,
        file_sha256="0" * 64,
        due_on=date(2019, 6, 1),
        everyone=True,
        published_by=user_id,
    )
    session.add(version)
    await session.flush()
    session.add(
        ReadSignReceipt(
            version_id=version.id,
            user_id=user_id,
            confirmed_at=utc_now(),
            signer_name=m.text("hr.read_sign_receipt.signer_name", limit=255),
            department_id=department.id,
        )
    )
    session.add(
        AccessReview(
            assignment_id=uuid.uuid4(),
            subject_id=user_id,
            reviewer_id=user_id,
            decision="KEEP",
            reason=m.text("access_review.reason", limit=1000),
            snapshot={"role_name": "x"},
        )
    )
    await session.flush()
    await _notices_of_others(session, m, user, department.id)
    await _airport_records(session, m, user_id, org_id)

    # Audit rows that copy a value of the person.
    audit_rows = [
        _audit(
            "account",
            uid,
            "account_profile",
            [_change("first_name", m.text("audit_entry.changes[account_profile]"))],
        ),
        _audit("account", uid, "account_email", [_change("email", email)]),
        _audit(
            "account",
            uid,
            "username",
            [_change("username", m.text("audit_entry.changes[username]"))],
        ),
        _audit("account", uid, "account_activation", [_change("email", email)]),
        _audit(
            "employee",
            uid,
            "account_contact",
            [_change("contact_phone", m.text("audit_entry.changes[account_contact]"))],
        ),
        _audit(
            "employee",
            uid,
            "user_profile",
            [
                _change("phone", m.text("audit_entry.changes[user_profile]")),
                _change(
                    "nationality",
                    m.text("audit_entry.changes[user_profile.nationality]"),
                ),
            ],
        ),
        _audit(
            "employee",
            uid,
            "user_address",
            [_change("line_1", m.text("audit_entry.changes[user_address]"))],
        ),
        _audit(
            "employee",
            uid,
            "profile_image",
            [_change("alt_text", m.text("audit_entry.changes[profile_image]"))],
        ),
        _audit(
            "platform_organisation",
            org_id,
            "organisation_invitation",
            [_change("email", email)],
        ),
        # An invitation to manage Barrels itself, when it was sent and when it was accepted.
        *(
            _audit(
                "superuser_invitation",
                str(uuid.uuid4()),
                record_type,
                [
                    _change(
                        "reason", m.text(f"audit_entry.changes[{record_type}.reason]")
                    )
                ],
            )
            for record_type in ("superuser_invitation", "account")
        ),
    ]
    session.add_all(audit_rows)
    await session.commit()
    return Person(
        mark=mark,
        user_id=user_id,
        email=email,
        organisation_id=org_id,
        contact_id=contact.id,
        places=m.places,
    )
