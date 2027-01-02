# Airport operations programme

**Status:** Phase 1 in progress. The first API slices of `opslog`, `incidents`
and `cases` are built (the safety screens are in `apps/web/ops`; the API in release tags
since v1.11.0 and v1.12.0). Phase 2 starts with the work orders API; the tenancies and
`fleet` APIs are also built.  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-23

Architecture: ADR-0067.

**7 Dec 2026 update:** the Janitor and Bus phone apps are Barrels crew apps
whose first customers are contractors (a janitorial contractor and a taxi and
tour operator), not airport departments. Each contractor is its own
organisation, owns its staff's work accounts and serves the airport as a client
site, so the organisation in the app path is the contractor's. See the 7 Dec
amendment to ADR-0079 and the owner decisions in ADR-0080.

## Why

Commercial airport-operations suites sell about 45 small modules (logbook,
incidents, safety management, work orders, inspections, passes, public request
forms and more) per airport, each with a setup fee and a monthly fee. Most of
the same capabilities are already listed in the GAA plan
(`docs/exec-plans/gaa-modular-monolith-implementation.md`, GAA-10 to GAA-19)
and none was built when this programme started. The owner wants as many of these features as possible built
into this repository, on the FastAPI platform that already exists.

Whether the modules are sold as Barrels products or stay modules for the
airport authority is not decided. ADR-0067 makes every module
organisation-scoped with its own entitlement, which works either way: the
airport authority is simply the first organisation switched on.

## Principles

- **Build on what exists.** Notifications, contacts, audit, storage, the
  outbox, HR training and parking, stores, janitorial areas and QR labels,
  feedback and flights already cover part of the list. Extend them before
  adding a domain.
- **One module, one FastAPI domain, one schema** in the main database
  (ADR-0003), with its own entitlement key and organisation-bound permission
  keys (ADR-0044). Screens follow later from the Barrels Design session.
- **Modules never import each other.** They exchange messages through the
  platform outbox (ADR-0026) and point at each other's records with a
  `(kind, id)` reference.
- **Records keep their history.** Original text is never overwritten without a
  trace (audit, ADR-0009); closed records lock; only authorised managers
  reopen.
- **Private by default where it matters.** Private entries and notes, restricted
  case access, no personal data beyond what the workflow needs.
- **Plain names.** "Corrective actions", never "CAP" (CAP here is the public
  weather-alert format). "Environmental management", not "environmental"
  (that domain holds forecast data).
- **Local rules.** Build to International Civil Aviation Organization (ICAO) and Eastern Caribbean requirements, not to any
  one country's reporting feeds.

## Coverage map

| Capability | What exists | Module and phase | GAA plan |
| --- | --- | --- | --- |
| Operations logbook, shift handover report | `opslog` API: logs, categories, entries, comments, automatic entries, photos, daily summary (#1911, #1924, #1941) | `opslog`, phase 1 | GAA-13 |
| Daily operations report, action list | `opslog` API and `apps/web/ops`: report of an airport and a day with versions and PDF, open items with an owner and a last day, weekly project notes (#1873) | `opslog`, phase 1 | |
| Incidents (occurrence, response timeline, checklists, review) | `incidents` API: lifecycle, timeline, notes, checklists, lock on close, persons, witnesses, damage, resources, manager alert, weather at the time, photos, record links (#1915, #1924, #1935, #1936) | `incidents`, phase 1 | GAA-12, GAA-14 |
| Safety, security, occupational health and safety, environmental management | `cases` safety core API: risk grid, assessments, corrective actions, investigation with contributing factors, 5 whys and approval (ADR-0069, #1919, #1942); hazard register with classes, reviews, controls and checks, links to cases and overdue lists; report places and a public report form without sign-in, with sorting into cases, incidents or closed (#1878, API only) | `cases` engine, phase 1 | GAA-12 |
| Work orders, assets, preventive maintenance | [Maintenance API](../api/workorders-reference.md) (#1880) | `workorders`, phase 2 | GAA-10 |
| Inspections (quality, pre-operational, ad hoc) | `inspections` API: checklists, plans, offline answers, findings (#1881); janitorial plans | `inspections`, phase 2 | GAA-10 |
| Keys and vehicles | [Key custody, vehicle checks, defects and reminders](../api/fleet-reference.md) (API only) | `fleet`, phase 2 | GAA-10 |
| QR codes for any record | janitorial area labels | shared helper, phase 2 | — |
| Configurable forms and permits | HR `workflow` (named approvers) | extend, phase 2 | GAA-16 |
| Contact groups | `contacts` (no groups) | extend `contacts`, phase 3 | — |
| Alerts and notifications with replies and text messages | `notifications` (bell, email), `push` | extend, phase 3 | GAA-14 |
| Bulk email to contact groups | `subscriptions`, newsletter | extend, phase 3 | — |
| Operations status board | `gmsdash` web app (weather only) | `statusboard`, phase 3 | GAA-13 |
| Security passes, visitor passes, airside vehicle and driver permits | [Passes API](../api/passes-reference.md): access and visitor passes (#1888); no vehicle or driver permits | `passes`, phase 4 | GAA-15 |
| Security guards: posts, patrol rounds, handovers, confidential reports | [Security shifts API](../api/guarding-reference.md) with screens in Operations; no equipment checks, certificates or offline rounds | `guarding`, phase 4 | — |
| Parking permits for non-staff | `hr/parking` (staff) | extend, phase 4 | GAA-04 |
| Training matrix by position, read-and-sign | `hr/training`, `hr/read_sign` | built except training sessions (#1890) | GAA-11 |
| Staff documents and announcements | `hr`, account app | extend, phase 4 | GAA-19 |
| Persons-of-interest list | nothing | phase 4, owner privacy decision first | — |
| Lost and found, passenger feedback, noise complaints, assistance requests, camera footage requests, prior-permission requests, surveys | `requests` API: lost property with found items, assistance, feedback, filming, late opening and cold storage, with forms on the public site (#1892); no staff screens, noise, footage or survey forms yet | `requests`, phase 5 | GAA-16, GAA-18 |
| Purchase orders | `stores` requisitions; budget item requests and a single-line purchase order API behind `purchase-orders` (#1894) | phase 5, screens and links to budget requests still to come | GAA-07, GAA-08 |
| Tenant leases, insurance expiry | [Tenancies API](../api/tenancies-reference.md) with handovers and inventory (#1898) | `tenancies`, phase 6 | GAA-16 |
| NOTAM requests (notices to airmen) | nothing | phase 6 | — |
| Wildlife observations and strikes | nothing | phase 6 | GAA-12 |
| Runway condition reports (ICAO Global Reporting Format) | nothing | phase 6 | — |
| Flight information display | `flights` (experimental) | continue under MBIA | — |
| Board of directors portal | nothing | phase 6, on controlled documents | GAA-19 |
| Organisation data export | organisation API keys | phase 6 | — |
| Microsoft sign-in | nothing | phase 6, auth ADR first | — |

## Phase 1 modules

### Operations log (`opslog`)

A chronological, searchable record of each day's activity, used for shift
handover and oversight.

- Several named logs per organisation (operations, security, duty managers),
  each with its own categories (up to three levels), permissions and rules.
- Entry: time (now or a stated time), author, category, text, optional
  location, attachments, private flag.
- Comments add updates without changing the entry. Edit rule per log: open,
  append only, or locked, with an edit window; every change is audited.
- Keyword, date, category and author filters; the listing refreshes.
- Other modules post automatic entries through the outbox, with a link back to
  their record. An entry can start an incident.
- Later slices: notifications by category, daily summary email of the last
  24 hours, structured logs (for example fuel or de-icing records), handover
  report that carries open items to the next shift.
- **Acceptance:** the next shift sees every entry and open item from the last
  shift; an edited entry still shows what it said before.

### Incidents (`incidents`)

One record per significant occurrence, from first report to manager review.

- Draft, open, closed. Closing locks the record; managers may reopen.
- Category decides the responsible manager, who is notified, and which
  checklists apply. A required checklist blocks closing.
- A shared **timeline** of time-stamped actions by several responders, kept
  apart from **notes** (detail, correspondence, photos). Private notes.
- Sections for persons involved, witnesses, damage, resources and the weather
  at the time (from Met Service observations, a Grenmet advantage).
- The report's classification, all optional: kind (near miss, incident,
  accident), severity (no harm to fatal), the immediate causes and how likely
  it is to recur. The list filters by kind and severity.
- For an injured person, the treatment given and who gave it: health data,
  shown only with the private key, like the injury notes.
- Two comments, one of the department and one of the safety office, each with
  its own permission; a later comment stands above the earlier, which stay
  readable. Corrective actions with an owner and a date live in the case made
  from the incident, not on the incident.
- The report is due at the safety office within 48 hours of the occurrence:
  the answer says when, whether it is overdue (still a draft) and whether it
  was handed over late. A late entry is accepted, not refused; an exercise has
  no due time. The list filters by `report_overdue`.
- Start a work order or a safety case from the incident; link several
  incidents to one case.
- Public report form (no sign-in, protected by the Cloudflare Turnstile bot check) and QR codes. Exercises use the
  same forms.
- **Acceptance:** every action in an emergency response is in one timeline
  with its time and author; nothing can change after closing without a reopen
  that is audited.

### Case engine (`cases`): safety, security, occupational health and safety, environmental management

One engine, several programmes, each its own entitlement and permissions.

- Issue from a concern, incident, inspection, audit finding or change of
  procedure; anonymous concern reporting where enabled.
- Risk assessments on a configurable likelihood × severity grid (5 × 5 by
  default), before and after controls, with acceptance recorded.
- Investigation: what happened, unsafe acts or conditions, contributing
  factors list, "5 whys" root cause, management approval. Built in the API
  (draft, submit, approve or return with a reason, waiver, per-programme
  factor list). Not yet: confidential investigations, the web screens.
- Corrective actions, short and long term, each with owner, due date,
  progress, evidence and an optional work order; plan approval and reminders.
- Hazard register with controls and responsible people; copy the last
  assessment forward when reviewing. Built in the API (#1878): classes,
  reviews, controls with checks, links to cases, overdue reviews and checks.
  Reports without sign-in come in through a place's printed code and wait to be
  sorted; those who sort get a bell, and the name and contact are removed a set
  number of months after sorting (12 unless the organisation sets another;
  counted from arrival while nobody has sorted it). The words and photo stay
  until staff remove them. Not yet: the web screens.
- Performance indicators as rates (for example per 100,000 aircraft
  movements) with alert levels; goals; audit templates whose answers create
  findings with their own corrective actions.
- **Acceptance:** only authorised roles see case details; every corrective
  action has an owner and a due date; risk before and after is on record.

## Later phases (one line each; detail goes in each module's issue)

- **Phase 2, maintenance:** work orders with assets, preventive schedules,
  time and parts per job, checklists; inspections with criteria, deficiencies
  that open work orders; QR codes on any record; configurable request forms on
  the HR approval workflow.
- **Phase 3, communication:** contact groups; alerts by email, push and text
  message with recipient replies; bulk email to groups with delivery reports;
  a status board for control rooms fed by the modules.
- **Phase 4, people and access:** passes (security, visitor, airside vehicle
  and driver) with expiry reminders; non-staff parking; position training
  matrix and read-and-sign documents.
- **Phase 5, public requests:** one `requests` domain for lost and found,
  passenger feedback, noise complaints, assistance, footage and
  prior-permission requests, and surveys; purchase orders on stores. Built so
  far (#1894): budget item requests, a department's ask to spend
  from its budget, approved in three steps and then taken over by the accounts
  office. The purchase order API supports equipment links and department
  approval levels behind a switch that defaults off. Still to come are purchase
  order screens, quotations and other attachments, a link
  from a request to a purchase order or to stock, an amount below which a step
  is left out, and a budget table to check the budgeted amount against.
- **Phase 6, aviation and governance:** NOTAM requests, wildlife records,
  runway condition reports, tenant leases, board portal, data export,
  Microsoft sign-in.

## Owner decisions still open

- Product or airport module: sold to other organisations, or only for the
  airport authority (does not block building; ADR-0067).
- Text messages cost money per message: provider and monthly budget.
- A persons-of-interest list holds sensitive personal data: whether to build
  it at all, and under what rules.

## Tracking

Tracking issue #1873 lists one issue per module (#1874 to #1901) and the three
owner decisions (#1902 to #1904). The owner said build on 25 Nov 2026
(ADR-0067); each issue's labels show its current state.
