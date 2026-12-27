"""Events' part of "Download your data": your profile, links, words, orders and tickets.

The other side of a connection, a block, a thread or a report is never named or numbered:
the file has your side, the date and your own words. A ticket's code is an admission
credential and is not given out.
"""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Row, Section, read_pages, utc_text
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


async def _profile(session: AsyncSession, person: Person) -> Section:
    r = await session.scalar(
        select(MemberProfile).where(MemberProfile.user_id == person.user_id)
    )
    rows: list[Row] = []
    if r is not None:
        rows.append(
            {
                "handle": r.handle,
                "display_name": r.display_name,
                "headline": r.headline,
                "bio": r.bio,
                "parish": r.parish,
                "interests": list(r.interests or []),
                "intents": list(r.intents or []),
                "visibility": r.visibility,
                "created_at": utc_text(r.created_at),
                "updated_at": utc_text(r.updated_at),
            }
        )
    return Section("events_profile", "Your Events profile", rows)


async def _links(session: AsyncSession, person: Person) -> list[Section]:
    uid = person.user_id
    rsvps = await read_pages(
        session,
        select(Listing.title, Listing.starts_at, Rsvp.created_at)
        .select_from(Rsvp)
        .join(Listing, Listing.id == Rsvp.listing_id)
        .where(Rsvp.user_id == uid)
        .order_by(Rsvp.created_at, Rsvp.listing_id),
    )
    saved = await read_pages(
        session,
        select(Listing.title, Listing.starts_at)
        .select_from(SavedListing)
        .join(Listing, Listing.id == SavedListing.listing_id)
        .where(SavedListing.user_id == uid)
        .order_by(Listing.starts_at, SavedListing.listing_id),
    )
    follows = await read_pages(
        session,
        select(Organiser.name)
        .select_from(Follow)
        .join(Organiser, Organiser.id == Follow.organiser_id)
        .where(Follow.user_id == uid)
        .order_by(Organiser.name, Follow.organiser_id),
    )
    organisers = await read_pages(
        session,
        select(Organiser.name)
        .select_from(OrganiserMember)
        .join(Organiser, Organiser.id == OrganiserMember.organiser_id)
        .where(OrganiserMember.user_id == uid)
        .order_by(Organiser.name, OrganiserMember.organiser_id),
    )
    groups = await read_pages(
        session,
        select(Group.name, GroupMember.role, GroupMember.status, GroupMember.joined_at)
        .select_from(GroupMember)
        .join(Group, Group.id == GroupMember.group_id)
        .where(GroupMember.user_id == uid)
        .order_by(GroupMember.joined_at, GroupMember.group_id),
    )
    threads = await read_pages(
        session,
        select(Thread.kind, Group.name.label("group"), Thread.created_at)
        .select_from(ThreadParticipant)
        .join(Thread, Thread.id == ThreadParticipant.thread_id)
        .outerjoin(Group, Group.id == Thread.group_id)
        .where(ThreadParticipant.user_id == uid)
        .order_by(Thread.created_at, Thread.id),
    )
    blocks = await read_pages(
        session,
        select(Block.created_at)
        .where(Block.blocker_id == uid)
        .order_by(Block.created_at, Block.blocked_id),
    )
    connections = await read_pages(
        session,
        select(Connection.requester_id, Connection.status, Connection.created_at)
        .where((Connection.requester_id == uid) | (Connection.addressee_id == uid))
        .order_by(Connection.created_at, Connection.id),
    )
    return [
        Section(
            "event_rsvps",
            "Events you said you will go to",
            [
                {
                    "event": r.title,
                    "event_starts_at": utc_text(r.starts_at),
                    "at": utc_text(r.created_at),
                }
                for r in rsvps
            ],
        ),
        Section(
            "saved_events",
            "Events you saved",
            [
                {"event": r.title, "event_starts_at": utc_text(r.starts_at)}
                for r in saved
            ],
        ),
        Section(
            "followed_organisers",
            "Organisers you follow",
            [{"organiser": r.name} for r in follows],
        ),
        Section(
            "organiser_teams",
            "Organiser teams you are on",
            [{"organiser": r.name} for r in organisers],
        ),
        Section(
            "event_groups",
            "Groups you belong to",
            [
                {
                    "group": r.name,
                    "role": r.role,
                    "status": r.status,
                    "joined_at": utc_text(r.joined_at),
                }
                for r in groups
            ],
        ),
        Section(
            "conversations",
            "Conversations you are in",
            [
                {"kind": r.kind, "group": r.group, "started_at": utc_text(r.created_at)}
                for r in threads
            ],
            note="The other people in a conversation are not named.",
        ),
        Section(
            "blocks",
            "People you blocked",
            [{"made_at": utc_text(r.created_at)} for r in blocks],
            note="Who you blocked is not listed. Ask us to lift a block.",
        ),
        Section(
            "connections",
            "Connections",
            [
                {
                    "direction": "sent" if r.requester_id == uid else "received",
                    "status": r.status,
                    "at": utc_text(r.created_at),
                }
                for r in connections
            ],
            note="The other person is not named.",
        ),
    ]


async def _words(session: AsyncSession, person: Person) -> list[Section]:
    uid = person.user_id
    messages = await read_pages(
        session,
        select(Message.body, Message.sent_at, Thread.kind)
        .select_from(Message)
        .join(Thread, Thread.id == Message.thread_id)
        .where(Message.author_id == uid)
        .order_by(Message.sent_at, Message.id),
    )
    announcements = await read_pages(
        session,
        select(Announcement.body, Announcement.posted_at, Group.name)
        .select_from(Announcement)
        .join(Group, Group.id == Announcement.group_id)
        .where(Announcement.author_id == uid)
        .order_by(Announcement.posted_at, Announcement.id),
    )
    reports = await read_pages(
        session,
        select(Report.subject_type, Report.reason, Report.status, Report.created_at)
        .where(Report.reporter_id == uid)
        .order_by(Report.created_at, Report.id),
    )
    suggestions = await read_pages(
        session,
        select(
            Suggestion.title,
            Suggestion.event_date,
            Suggestion.start_time,
            Suggestion.venue,
            Suggestion.category,
            Suggestion.parish,
            Suggestion.source,
            Suggestion.notes,
            Suggestion.status,
            Suggestion.created_at,
        )
        .where(Suggestion.submitted_by == uid)
        .order_by(Suggestion.created_at, Suggestion.id),
    )
    return [
        Section(
            "messages",
            "Messages you wrote",
            [
                {"conversation": r.kind, "sent_at": utc_text(r.sent_at), "body": r.body}
                for r in messages
            ],
        ),
        Section(
            "announcements",
            "Announcements you wrote",
            [
                {"group": r.name, "posted_at": utc_text(r.posted_at), "body": r.body}
                for r in announcements
            ],
        ),
        Section(
            "reports",
            "Reports you made",
            [
                {
                    "about": r.subject_type,
                    "reason": r.reason,
                    "status": r.status,
                    "at": utc_text(r.created_at),
                }
                for r in reports
            ],
        ),
        Section(
            "event_suggestions",
            "Events you suggested",
            [
                {
                    "title": r.title,
                    "date": utc_text(r.event_date),
                    "start_time": r.start_time,
                    "venue": r.venue,
                    "category": r.category,
                    "parish": r.parish,
                    "source": r.source,
                    "notes": r.notes,
                    "status": r.status,
                    "at": utc_text(r.created_at),
                }
                for r in suggestions
            ],
        ),
    ]


async def _tickets(session: AsyncSession, person: Person) -> list[Section]:
    uid = person.user_id
    orders = await read_pages(
        session,
        select(
            Listing.title,
            Order.status,
            Order.created_at,
            select(func.count(Ticket.id))
            .where(Ticket.order_id == Order.id)
            .correlate(Order)
            .scalar_subquery()
            .label("tickets"),
        )
        .select_from(Order)
        .join(Listing, Listing.id == Order.listing_id)
        .where(Order.user_id == uid)
        .order_by(Order.created_at, Order.id),
    )
    tickets = await read_pages(
        session,
        select(
            Listing.title,
            TicketTier.name.label("tier"),
            Ticket.status,
            Ticket.created_at,
            Ticket.cancelled_at,
            Admission.admitted_at,
        )
        .select_from(Ticket)
        .join(Listing, Listing.id == Ticket.listing_id)
        .join(TicketTier, TicketTier.id == Ticket.tier_id)
        # A ticket is admitted once (``ticket_id`` is unique), so no row doubles.
        .outerjoin(Admission, Admission.ticket_id == Ticket.id)
        .where(Ticket.user_id == uid)
        .order_by(Ticket.created_at, Ticket.id),
    )
    return [
        Section(
            "event_orders",
            "Your ticket orders",
            [
                {
                    "event": r.title,
                    "tickets": r.tickets,
                    "status": r.status,
                    "ordered_at": utc_text(r.created_at),
                }
                for r in orders
            ],
        ),
        Section(
            "event_tickets",
            "Your tickets",
            [
                {
                    "event": r.title,
                    "ticket_type": r.tier,
                    "status": r.status,
                    "issued_at": utc_text(r.created_at),
                    "admitted_at": utc_text(r.admitted_at),
                    "cancelled_at": utc_text(r.cancelled_at),
                }
                for r in tickets
            ],
            note="The ticket codes are not in this file: they open the door. "
            "Amounts, payment method and refunds are the organiser's record.",
        ),
    ]


async def about(session: AsyncSession, person: Person) -> list[Section]:
    return [
        await _profile(session, person),
        *await _links(session, person),
        *await _words(session, person),
        *await _tickets(session, person),
    ]
