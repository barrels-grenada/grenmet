# Barrels Grenada Product Direction

**Status:** Working product direction  
**Recorded:** 2026-07-19  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-11

## Purpose

This page keeps the product rules and direction that engineering work in this
repository depends on: what the resident-facing and business experiences are,
how accounts and identity separate, what the first transactional product
includes, and the loyalty, AI, trust and data rules every product follows.

Barrels business strategy (mission, market, revenue model, pricing, service
lines and company sequencing) is maintained by Barrels Grenada outside this
public repository. Engineering priority and status live in the
[Barrels Portfolio Implementation Plan](../portfolio/barrels-portfolio-implementation-plan.md);
GAA and GMS client delivery is governed by the
[GAA/GMS Client Programme Plan](../portfolio/gaa-gms-client-programme-plan.md).
The [Barrels AI and Data Platform Strategy](barrels-ai-strategy.md) records the
engineering direction for AI and data capabilities.

This document does not authorize implementation, infrastructure changes,
payment processing, regulated activity, or changes to the transition plan.
Each initiative still requires its own discovery, approval, implementation
boundary, and verification.

## Product model

### Barrels App

The resident-facing experience connects discovery, transactions, participation,
and personal activity. The company homepage exists at `barrels.gd`. The current
candidate for a separate daily personal home is `dash.barrels.gd`; the final
hostname and long-term role of the corporate homepage remain undecided.

The Barrels App should eventually provide one coherent entry point without
forcing every product into one application, deployment, or code boundary.

### Connected ecosystem direction — 31 October 2026

The owner is exploring a living digital ecosystem for people and organisations.
The choices below are confirmed planning direction, not implementation or launch
approval. Existing portfolio priorities remain in force.

- **Daily home:** personal activity first (upcoming appointments, tickets,
  orders and relevant updates), with a smaller discovery section. Start with
  one consistent layout and immediate access; choosing interests is optional.
  Account management belongs within this experience too.
- **Independent products:** people can complete everyday tasks inside an app
  without visiting the daily home. Products and client businesses retain their
  own identities and purpose while participating in Barrels.
- **Personal identity:** one personal Barrels account from the start across
  Barrels apps and client customer experiences. Each app has separate sessions
  and permissions; shared sign-in never grants blanket application access.
- **Customer continuity:** the preferred default is to show a person's own
  bookings, tickets and purchases across participating businesses in their
  home. This does not expose those records to other businesses or establish
  permission for cross-product marketing or recommendation use.
- **Work separation:** personal and work accounts are distinct and use different
  email addresses. Each business has a separate work account for the person,
  including business owners. Work accounts are invitation-only, except when
  creating a business workspace and its first owner account. Work permissions
  and records must not be combined with the personal home.
- **Public participation:** personal profiles are private by default. People
  explicitly choose to participate publicly, using one chosen display name
  and public identity across Barrels. They choose open or approval-required
  following. Private customer activity remains private.
- **Community:** an eventual X-like app is part of the long-term direction.
  Posting mechanics, moderation, launch scope and scheduling need later
  discovery; they are not decided by this amendment.
- **Business and client services:** Barrels serves both consumers and business
  operations. Organisations may buy standalone or custom software without
  appearing in a public marketplace or discovery experience.

[ADR-0080](../adr/0080-barrels-access-model.md) (accepted 7 Dec 2026) records
the architecture for the work separation above: staff get a work account owned
by their organisation, separate from any personal Barrels account, with an
account switcher in every app. It is not built beyond what that record's
Evidence section lists. Do not reinterpret existing grants or split live
accounts outside its migration plan.

The source brainstorm also proposes responsive interactions, saves and follows,
activity history, recognition, optional gamification, collections, annual recaps,
and AI assistance. These are candidate capabilities, not a blanket approved
backlog. Standard/Playful modes, digital-asset trading, universal points and a
first connected journey remain undecided. Reuse existing rewards capabilities;
their approved rules and launch gates still apply.

### Barrels Business

The organization-facing operating experience. Verified organizations should
eventually be able to manage relevant combinations of:

- Public profiles, locations, products, and services
- Events, bookings, orders, and customer requests
- Payments, refunds, receipts, and settlement information
- Customer communication and notifications
- Staff access and operational roles
- Promotions and loyalty programmes
- Operational reporting and analytics

Barrels Business should not be confused with the internal Barrels control plane
at `admin.barrels.gd` (`apps/web/admin`).

### Barrels Platform

Reusable capabilities are shared where product needs justify them: identity
and organisation accounts, records for businesses, services, events and
locations, search and discovery, booking, ordering and ticketing, payment
provider integrations, notifications, documents and receipts, loyalty and
rewards, operational analytics, and the AI and data capabilities in the
[AI and data platform strategy](barrels-ai-strategy.md).

Capabilities should be introduced to solve demonstrated product needs. A
shared platform must not become an excuse to build speculative infrastructure
before a product requires it.

### Product portfolio

Signal, Events/Tickets, and other approved Barrels products retain clear
identities and responsibilities. Barrels also delivers software for clients,
including GAA public services, the GAA staff platform, and GMS meteorological
services. Client programmes may consume Barrels Platform capabilities where
doing so reduces duplication without turning the client or its departments into
Barrels products.

The [transition plan](../exec-plans/barrelsgd-transition.md) remains
authoritative for the repository boundaries among Barrels, GMS, Signal, MBIA,
and GAA. The portfolio plan governs priority; the client programme plan governs
institutional outcomes and acceptance.

## Events and Tickets scope

Barrels Events and Barrels Tickets began as one product with event discovery
and ticketing modules. Split them only if their branding or operations
materially diverge. The built state is recorded in the
[portfolio register](../portfolio/barrels-portfolio-implementation-plan.md#portfolio-register)
and `apps/web/events/AGENTS.md`.

The initial scope:

- Public event discovery without mandatory sign-in
- Verified organizer accounts
- Free public events
- Registration-based events
- Paid ticketed events
- Event pages, search, filters, categories, dates, and locations
- Organizer event creation and controlled publishing
- Checkout through approved payment providers
- Digital tickets and QR-based check-in
- Cancellation and refund workflows
- Transactional email and notifications
- Organizer sales and attendance reporting
- Moderation, audit history, and support tools

Event publishing is restricted to verified organizers. Residents may suggest
missing events, but suggestions require review before publication.

Comments, follower counts, open-ended public posting, influencer mechanics,
and engagement-oriented feeds are outside the initial product.

## Loyalty and responsible gamification

Loyalty should reward completed real-world actions, not attention or screen
time. It has three separate concepts.

### Merchant rewards

Businesses fund and control their own offers while Barrels provides the
infrastructure. Examples include digital stamp cards, repeat-purchase rewards,
ticket credits, discounts, upgrades, and early access.

Merchant-specific rewards should precede a universal points programme. They
are easier to explain, fund, account for, and test.

### Barrels Passport

Gamification, rewards and points are a core Barrels product pillar (owner
decision 2026-10-20, ADR-0030). Challenges encourage useful discovery. Examples include attending cultural events, visiting multiple
parishes, exploring Carriacou or Petite Martinique, supporting new local
businesses, or completing a festival trail.

Users may receive stamps, badges, collections, points, streaks, opt-in
leaderboards and occasional sponsored benefits. Three consumer-protection
lines stay:

- No hidden expiry. Points expire after 12 months with no activity, with a
  reminder 30 days before.
- Point values are clear.
- A lapsed streak never removes points already earned.

Still avoided: public spending leaderboards, randomized prize mechanics, and
rewards for repeatedly opening the app (streaks count real-world check-ins).

### Trust signals

Verified purchaser, verified attendee, verified organizer, and established
business indicators should be separate from spendable rewards. Trust must not
be purchasable, transferable, or based primarily on popularity.

### Universal Barrels Points

A cross-business points programme should be considered only after merchant
rewards and Events/Tickets demonstrate demand and sound operations. If
introduced, points need clear value, funding, expiration, refund, settlement,
accounting, fraud, privacy, and regulatory rules.

Initially avoid cash withdrawals, person-to-person transfers, speculative
point purchases, cryptocurrency conversion, and any design that functions as
an unapproved stored-value wallet.

The reward system should support pending and confirmed entries, automatic
refund reversals, unique transaction references, redemption limits, duplicate
check-in prevention, suspicious-activity review, and audited manual
adjustments.

## AI and personalization

AI should make reliable information easier to understand and actions easier to
complete: personalizing relevant events, alerts, services and opportunities,
summarizing what matters today, improving search, helping organizers prepare
event information, assisting business operators with routine work, and
supporting customers through transactional workflows.

AI is an enabling capability, not the primary product. Recommendations should
be explainable where practical, personalization should be controllable, and
high-impact actions should remain under user or authorized organizational
control.

## Trust, data, and resilience

The guiding model is one platform with distributed ownership.

- Organizations retain appropriate ownership of their operational data.
- Organizations can export their data in usable formats.
- Customer and operational data is isolated between organizations.
- Users receive meaningful consent and personalization controls.
- Sensitive and administrative actions have audit records.
- Paid placement is clearly labelled.
- Reviews and trust signals are connected to credible interactions where
  practical.
- Essential records and exit procedures account for outages and service
  discontinuation.
- Barrels does not sell sensitive personal or institutional data.

Privacy, consumer protection, payments, identity, data retention, and other
regulated areas require specific legal and operational review before launch.
