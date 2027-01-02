# Data protection statements

**Status:** Draft for owner approval (#1318); each statement is published only once the owner approves it
**Owner:** Barrels Grenada engineering
**Last updated:** 2026-12-19

One short statement per product: who is responsible for the data, what is stored and why, how long it is kept, who can see it, what leaves our servers and how to ask for a copy or deletion. Every row comes from the product's models and `AGENTS.md`, from [ADR-0033](../adr/0033-data-ownership.md) and [ADR-0037](../adr/0037-monitoring-vendors.md), and from the single inventory in [data-architecture.md](../data-architecture.md) ("Personal data inventory and vendors"). That inventory stays the source: when it changes, update the statement in the same pull request. These are engineering statements of what the code does, not legal wording.

| Product | Statement | Public page it should link from |
| --- | --- | --- |
| Barrels Bookings | [bookings.md](bookings.md) | Barrels privacy page (`apps/web/barrels/privacy/index.html`); Bookings has no page of its own yet |
| Barrels Events | [events.md](events.md) | `apps/web/events/src/app/(public)/privacy/page.tsx` |
| Barrels HR | [hr.md](hr.md) | None: HR is a signed-in staff product, with no public page yet |

## What is the same in every product

**Who is responsible.** Barrels Grenada owns the software and runs the platform. In Barrels' own products (Bookings, Events) each business controls its own records on it (ADR-0033 amendment, item 3). GAA and GMS own their data and Barrels only processes it for them (ADR-0033 amendment, item 1): where a statement says GAA, that is the case.

**Where it is processed.** On Barrels' own servers at DigitalOcean (region `nyc1`, [infrastructure.md](../infrastructure.md)), behind Cloudflare. Daily database backups are kept 30 days on the production runner and on DigitalOcean Spaces (bucket rule `production-30-days`, infrastructure.md). A deleted record stays in a backup until that backup expires.

**What goes to other companies** (full list: data-architecture.md "Vendors that touch personal data"; public list: `apps/web/barrels/privacy/subprocessors/index.html`).

| Company | Gets | Personal data? |
| --- | --- | --- |
| Sentry | Error reports. Names, emails, phone numbers, message and booking contents and request bodies are never sent; internal account and organisation ids may be (ADR-0037) | No names or contact details |
| Better Stack | Uptime checks | None by design |
| Resend | Recipient address and text of each email we send | Yes, to deliver the email |
| Stripe, WiPay | Payment details typed on their pages and payment status; we keep ids, amounts and dates, never card numbers | Yes, only where a product takes payment |
| PostHog | Without asking: cookieless funnel events from the Bookings flow, the Events ticket claim and checkout, and account sign-in (`packages/ui/src/lib/funnel-analytics.ts`). Only allow-listed ids and event names, a random id kept in memory for one page load, no cookie or storage, GeoIP off; Do Not Track and Global Privacy Control switch it off. The PostHog provider on public sites: a count without cookies or id; identified events after consent, or by default outside the opt-in countries (ADR-0075) | Yes on Events for a signed-in account (internal id only, never one recorded as under 13); otherwise no |
| Google Analytics | Page views on public sites (Barrels, GMS), only after consent | No |
| Cloudflare | Visitor network address and request details for every proxied request; spam check on forms | Yes, as host and proxy |

**Never collected** (from the code): card numbers; biometric data (the HR terminal import stores only a device user id and a punch time); NIS numbers and bank account numbers (HR payroll); the person's country (always Grenada); a date of birth the person did not choose to give (optional, never asked at sign-up; staff holding `user.date_of_birth.override` can add one, audited, with a reason).

**How to ask for a copy, a correction or deletion.**
- Delete: a person signs in to the Account app and uses **Delete my account** (`apps/web/account/src/app/delete-account/page.tsx`, API `DELETE /auth/users/me`). It needs a sign-in from the last 10 minutes. Deletion anonymises the account (name, email, phone, address, photo, sessions, roles are removed), as described in [security.md](../security.md) "Account deletion (anonymisation)". What each product keeps is in its statement.
- Copy: a person signs in to the Account app, opens "Download your data" (`/your-data`), and downloads their data (API `POST /auth/users/me/export`, `json` or one plain `html` page, through the Account app's own proxy). It needs a sign-in from the last 10 minutes (the check deleting the account uses), at most five downloads in 24 hours per account, and one audit line that records that a download was made and in which format, never its content. The file is built when asked and sent in the same answer; no copy is stored and no link is made. A short mail tells the person that a download was made, without its content. It holds the account, photo, sign-ins, agreements, organisations, the businesses that hold a record linked to the account (with the time of the link, never the name, phone or address they hold), the bookings, waiting lists and choices made since that link or claimed, Events, rewards, the airport pass requests the person made (with the reason given, which the applicant can read with the request), and the names of the mailing lists confirmed on the verified address. It never holds secrets or tokens, or who the other person is in a connection, conversation, gift or block. It names what it does not hold, why and whom to ask: employer records (ask the HR team), a business's private notes, the notes, names and reasons typed with a booking and the name, phone and address a business has (a booking does not show which account typed them), contact forms, data requests and request forms such as lost property or assistance (a form does not prove who typed the address; ask Barrels Grenada or the organisation written to), the organisation's own records of its work (work orders, inspections, vehicles, keys, tenant handovers, visitor passes), employer records such as read-and-sign receipts, staff training, the operations log, incident reports, safety cases and the hazard register, safety reports sent without signing in (ask the organisation), the staff bus's saved stop, check-ins and runs driven (its own database, not read yet), mailing lists that are not confirmed, bookings and business records that are not linked to the account or are from before the link (unless claimed) (claim past bookings in My bookings, or ask the business), organisations' billing records, reports about the person and safety checks, and security and delivery logs. A change to what a table holds goes into `tests/personal_data/export_map.py` and the domain's `personal_data.py`.
- Correction: name, email and phone can be corrected in the Account app. For anything else email support@barrels.gd, the address the Barrels privacy page gives.
- Staff of GAA and GMS: ask the HR team of the organisation; it is the controller, and Barrels carries the request out on its instructions (ADR-0033 amendment).

## Retention decisions the owner has recorded

Owner, 29 Nov 2026 ([backlog-queue.md](../exec-plans/backlog-queue.md), #1318 comment): queued and sent mail 90 days; event records 2 years; audit log 7 years; newsletter subscriptions and pending invitations erased when an account is deleted; legal and financial records stay as the law requires. Mail, subscriptions and invitations are enforced in code (security.md "Data retention"). The 2-year event rule and the 7-year audit rule are **not yet enforced by any purge**, and data-architecture.md still says "10 years minimum" for the audit log. The statements say "not yet set" where the periods disagree or no code applies them, and the owner confirms the final values when approving.
