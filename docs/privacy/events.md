# Barrels Events: data protection statement

**Status:** Draft for owner approval (#1318)
**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-19

Common parts (processing place, other companies, never collected, how to ask): [README.md](README.md). Code: `apps/api/fastapi/src/events/` (`models.py`, `AGENTS.md`). The public page (`apps/web/events/src/app/(public)/privacy/page.tsx`) is an owner-review draft and should link here once approved.

**Who is responsible.** Barrels runs the platform; each organiser controls its own event and ticket records on it (ADR-0033 amendment, item 3). Barrels is responsible for the member profile, sign-in and messages of the platform itself.

| Data | Why | Kept |
| --- | --- | --- |
| Member profile: handle, display name, headline, bio, parish, interests, intents, visibility (`member_profiles`) | To show who you are to members, as you choose | Deleted when the account is deleted (Events' account-deletion step, `src/events/account_deletion.py`), so the handle, name, headline, bio, parish and interests are no longer found by handle, in suggestions, member lists or "going" previews |
| RSVPs, saved listings, follows, connections, blocks, reports (`rsvps`, `saved_listings`, `follows`, `connections`, `blocks`, `reports`) | To run the member features and moderation | Not yet set. A report keeps the text the person wrote (`reason`) after the account is deleted, as moderation evidence; how long is not decided |
| Messages and thread membership (`messages`, `thread_participants`) | Messages you send to members and groups | Not yet set |
| Orders and tickets: buyer name, phone, email through the contact, amounts, payment ids, ticket code (`orders`, `tickets`) | To sell, deliver and refund tickets | Event records: 2 years is the owner decision of 29 Nov 2026, not yet enforced by any purge. Financial records follow the law |
| Entry scans: ticket, who scanned, time, method (`admissions`); scan helper invitations with a hashed device marker (`scan_volunteer_invites`) | Door check-in | Not yet set |
| Emails about orders and events (`outbound_email`) | Delivery | Final rows deleted after 90 days |
| Newsletter email address (`list_subscription`) | Newsletter you asked for | Unconfirmed signups deleted 7 days after the last confirmation email; unsubscribed keep only a hash |

**Who can see it.** Your profile is visible as its `visibility` setting says. An organiser's team sees that organiser's orders and attendees with keys such as `events.tickets.sell`, `events.ops.door`, `events.ops.refunds` and `events.settlement.view`; moderators with `events.moderate` see reports; door staff scan with `events.door.scan`. Messages are visible only to the people in the thread and to moderators acting on a report. Another organiser never sees them.

**Other companies.** Resend (email), Stripe (card payments, test mode only for Events today), PostHog cookieless funnel counts on event views, checkout and ticket claim (sent without asking, see the README), plus the README list.

**Asking for deletion.** **Delete my account** anonymises your account and removes your profile photo. Orders and tickets stay as the organiser's and the financial record, with the buyer link hidden on organiser reads after erasure (#2235). Events' account-deletion step also deletes member profiles, RSVPs, saved events, organiser follows, connections, blocks you made, and group and thread membership, and replaces your words in messages and group announcements other people can still read; a suggestion keeps the event details and loses who sent it. Blocks other people made and the append-only history keep ids only. Moderation reports stay with the text the person wrote in them (`reports.reason`, kept as moderation evidence; how long is not decided).

**Not yet set:** retention for RSVPs, social data, messages and scan records; and the audit period (7 years in the owner decision, 10 years minimum in data-architecture.md).
