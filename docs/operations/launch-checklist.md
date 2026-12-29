# Launch checklist: legal, support and access status

**Status:** Active checklist; evidence from the repository on 2026-10-30, with the privacy, terms, hosting, restore drill and authenticator lines re-checked on 2026-12-11  
**Owner:** Barrels Grenada engineering (decisions: repository owner)  
**Last updated:** 2026-12-22

The launch has happened; the open items below remain. This table covers the
non-monitoring launch gaps. Monitoring inputs are in [launch monitoring inputs](launch-monitoring-inputs.md);
response is in the [incident runbook](incident-runbook.md). Engineering does not
draft legal text. Wherever a page is missing, the table lists what it must cover
and flags it for the owner and a lawyer.

## Status summary

| Item | Owner | State | What is missing |
| --- | --- | --- | --- |
| Privacy notice | Owner, with a lawyer; client sponsor for GAA and GMS sites | Partial: the platform policy `barrels.gd/privacy` (since 1 Dec 2026, linked from auth, account and bookings) and 4 app pages; 3 app pages are marked in code as drafts awaiting owner review and the gms page carries no marker | Lawyer review (not recorded); pages or links for the public apps without one (below) |
| Terms of service | Owner, with a lawyer | Platform terms at `barrels.gd/terms` since 1 Dec 2026, linked from account and the bookings storefronts; one informal "terms of use" section on the CAP hub | Lawyer review (not recorded); a record of what each user accepted |
| Support route | Owner | Address chosen: `support@barrels.gd`, linked from auth, bookings, babydoll (Barrels credit only), cap, elections and docs (2026-10-30). gms and mbia are left to the clients | Mailbox live: `support@barrels.gd` forwards through Cloudflare Email Routing (owner set up and tested end to end, 2026-10-30). Still open: a named person or role behind it and a response target |
| Restore drill | Engineering, owner approves the run | Done for the core backup: passed against the production backup on 4 and 9 Nov 2026 | The optional application check (`api_check`) has not been run |
| Authenticator enforcement | Owner | Code ready; an environment enforces only once the owner sets `AUTH_PRIVILEGED_MFA_MODE=enforce` there. The current value is the GitHub environment variable; it is not copied into this public repository | Rollout gates per environment: key backup, rollout run, a second superuser, staging acceptance and the variable ([below](#authenticator-enforcement)) |

## Privacy notice

Pages that exist (mbia, signal and events carry a code comment saying the wording,
contact route and retention periods need owner review; the gms page has no such
marker, so treat it as unreviewed too):

| App | Page | Notes |
| --- | --- | --- |
| mbia (airport site) | `apps/web/mbia/src/app/privacy` | Covers the contact form and a 24 month deletion period; the contact address and wording need the client's confirmation |
| signal | `apps/web/signal/src/app/privacy` | Points to the Barrels contact page for requests |
| events | `apps/web/events/src/app/(public)/privacy` | Points to the Barrels contact page for requests |
| gms (public weather site) | `apps/web/gms/src/app/(pages)/privacy` | Linked from its footer; points to its contact page |
| barrels (platform policy) | `apps/web/barrels/privacy/index.html` (`barrels.gd/privacy`) | Linked from auth and account (consent prompt) and the bookings storefronts |

Apps in the production catalogue that are public (or have public sign-up) and
have **no privacy notice page or link to the platform policy** (auth, account and
bookings link to `barrels.gd/privacy`):

| App | Why it needs one |
| --- | --- |
| babydoll (client site, Cloudflare Pages) | Booking links and contact; analytics consent applies |
| cap (public alert hub) | Probably collects little; confirm whether any personal data or analytics are used |
| elections | Public site with a register page; confirm what, if anything, it collects |
| docs | Has a feedback route; confirm what it stores |

Staff-only apps (admin, gaa-admin, gmsdash, cms) do not need a public notice but
need an internal staff data notice from the owner.

A privacy notice must cover (owner and lawyer to confirm; not drafted here):

- who is responsible for the data, and the contact for requests;
- what is collected per form and per feature (accounts, bookings, contact
  messages, newsletter, analytics with consent, Sentry error data without personal
  data, logs);
- why each item is used and the lawful basis;
- who receives it (hosting, email, error monitoring, analytics, payment and
  bot-protection providers) and any transfer outside Grenada;
- retention period for each kind, and how deletion works;
- user rights and how to exercise them;
- cookies and consent, matching what the sites really do;
- how to complain and how breaches are handled.

## Terms of service

The platform terms are at `barrels.gd/terms` (`apps/web/barrels/terms/index.html`,
1 Dec 2026), covering Barrels software including Bookings and subscriptions. A
lawyer's review is not recorded here. The CAP hub (`apps/web/cap/src/app/about`) has a
short "Terms of use" list that says alerts are shown as issued; that is a
disclaimer, not a contract.

Still to check against that page, with the owner and a lawyer:

- which apps need terms at all (at least auth, bookings and any paid or
  account-based service; public information sites may need only a disclaimer);
- acceptable use and account responsibilities;
- booking, payment, refund and cancellation terms where money is taken;
- service availability, warning and forecast disclaimers (agreed with the client);
- intellectual property and content ownership (Barrels, client, user);
- liability, governing law and how changes are announced;
- the link on sign-up and checkout, and a record of what the user accepted.

## Support route

| App | Route found in the repository | Gap |
| --- | --- | --- |
| barrels (company site) | Contact form (`/contact/`) posting to the API, with `support@barrels.gd` under it | None found; confirm someone reads it and by when they answer |
| gms (public weather site) | `/about/contact` and `/help` pages | Confirm who answers and the stated hours |
| mbia | Contact page and a client address, plus a contact form API | Client to confirm the address is monitored |
| signal | Refers visitors to the Barrels contact page | Depends on the Barrels contact route being staffed |
| events | Refers visitors to the Barrels contact page | Same |
| babydoll | Contact page with studio address and hours; footer credit "Website support: support@barrels.gd" (Barrels-run website only; the salon's own contact is unchanged) | Salon email or form for appointments is the client's choice |
| bookings | Business contact text on the not-found and error pages; footer link to the Barrels contact page; `support@barrels.gd` on the home page, the error page and the studio's set-up and plan pages, and behind "Report listing" | Mailbox live (Cloudflare Email Routing) |
| auth | Account help line under every sign-in and account page, linking `support@barrels.gd` | Mailbox live (Cloudflare Email Routing) |
| cap | `support@barrels.gd` on the about page and the error page | Mailbox live (Cloudflare Email Routing) |
| elections | Footer link "Contact us" to the Barrels contact page (independence line kept); `support@barrels.gd` on the error page | Mailbox live (Cloudflare Email Routing) |
| docs | Feedback route and a help link; footer "Contact support" opens the Barrels contact page; `support@barrels.gd` on the error page | Confirm where feedback goes and who reads it |

Decided 2026-10-30: `support@barrels.gd` is the one monitored address for the
public Barrels apps. It is defined once in `packages/ui/src/lib/support.ts`.
Since 29 Dec 2026 (owner decision) it stands only where a person needs help, not
on every page: footers and menus link the contact page (`BARRELS_CONTACT_HREF`).
The mailbox is live: the owner set up Cloudflare Email Routing forwarding and
tested it end to end (2026-10-30). Still open for the owner: the person or role
behind it and a response target. List them in the
incident runbook's contact sheet. gms and mbia support routes are the clients'
decision and are not covered by this address.

## Restore drill

Source: [restore drill](restore-drill.md). State (updated 14 Nov 2026): the drill
**has run against the real production backup and passed**, on 4 Nov 2026 (run
41789991594) and on 9 Nov 2026 (run 42679143332, which closed
[#926](https://github.com/barrels-grenada/grenmet/issues/926)). It now also runs twice a month (the 1st and the 15th).
This section said on 30 Oct 2026 that it had never run and that its key was
missing. That is no longer true.

The read-only Spaces key (`DO_SPACES_READ_ACCESS_KEY_ID` and
`DO_SPACES_READ_SECRET_ACCESS_KEY`) was added to the `production-backup`
environment on 3 Nov 2026 (checked with `gh secret list`, names only). A failed
scheduled run opens an issue (see the restore drill page).

Still open: the optional application check (`api_check`) has not been run, so the
drill proves the restore, the migration match and the row counts, but not that the
running application recovers from the restored data. Also open: the row-count
floors file (`docs/operations/restore-drill-floors.json`) does not exist yet, so
the row-count check has no floors to enforce.

## Authenticator enforcement

Source: [privileged MFA](privileged-mfa.md). State: implemented and ready for
staged acceptance. The deploy renderer defaults `AUTH_PRIVILEGED_MFA_MODE` to
`disabled` when the variable is unset, and an environment enforces only once
the owner sets the variable to `enforce` there. The current value is the GitHub
environment variable itself; it is not copied into this public repository. The
secret `AUTH_TOTP_ENCRYPTION_KEYS` exists in staging and production (production
set 2026-10-30). On 2026-11-15 a named production superuser on a `barrels.gd`
address enrolled an authenticator and saved recovery codes. A privileged
account's first authenticator needs a code emailed to the account's own address
(`src/auth/totp_enrolment.py`), so an account whose address receives no mail
cannot enrol; gate 3 covers the bootstrap first superuser.

Gates before enforcement, per environment:

1. Confirm a separate protected backup copy of the production
   `AUTH_TOTP_ENCRYPTION_KEYS` exists.
2. Run the rollout dry run, apply and readiness check for each environment.
3. A second independent superuser enrols and saves recovery codes; retire the
   first superuser by deactivating it (not deleting it: start-up recreates it by
   email) and rotating `FIRST_SUPERUSER_PASSWORD`.
4. Staging acceptance with disposable accounts and recovery tested.
5. Set the variable `AUTH_PRIVILEGED_MFA_MODE=enforce` in staging, then
   production, and redeploy.

Owner decision: enforce before launch or launch with it disabled and a dated plan.
The related gap "MFA enforcement for all staff accounts" is tracked in
[cybersecurity continuity](cybersecurity-continuity.md#10-gaps-requiring-closure).
Also tick the provider accounts in the [account 2FA checklist](account-2fa-checklist.md).

## Related

- [Launch monitoring inputs](launch-monitoring-inputs.md)
- [Incident runbook](incident-runbook.md)
- [Release runbook](release-runbook.md)
- Archived September launch records: [post-launch review](../archive/post-launch-review.md),
  [launch findings register](../archive/launch-findings.md)
