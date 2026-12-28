# ADR-0079: Airport and Met ecosystem: front doors, department apps and the weather-to-operations bridge

## Status

Accepted 7 Dec 2026 (owner decisions in a planning session; issue #2880).
Applies these earlier records to the GAA airport and the GMS met office:
- [ADR-0077](0077-module-boundaries.md): module boundaries;
- [ADR-0078](0078-barrels-platform-architecture.md): manifests, add-ons as
  entitlements, events.

Extends:
- [ADR-0039](0039-gaa-staff-platform.md): the staff platform;
- [ADR-0040](0040-staff-attendance.md): attendance;
- [ADR-0043](0043-hostnames-tenancy-and-port-allocation.md): hostnames;
- [ADR-0067](0067-airport-operations-modules.md): airport operations modules;
- [ADR-0069](0069-case-engine.md): the case engine.

The operations log, incidents, cases, janitorial and transport backends are
built. Since this record (checked 12 Dec 2026): the aviation met module
(`src/aviationmet`, aerodrome and wind-shear warnings, API only), typed
integration events (`src/integration_events.py`, #2886; aviation met publishes
`aviationmet.*` events), the ops picture read model (`src/opspicture`,
`GET /opspicture/org/picture`, API only, #2887; fed by aviation met warnings,
ops log entries and incidents) and the Janitor app scaffold
(`apps/pwa/janitor`, Today and Me tabs). The Operations Center front end and the
Bus app do not exist yet. The build order is at the end.

### Amendment (7 Dec 2026)

Owner decision later on 7 Dec; where the record below differs, this amendment
governs:
- **Janitor and Bus are Barrels crew apps whose first customers are
  contractors**, a janitorial contractor and a taxi and tour operator, not GAA
  departments. Each contractor is its own organisation and owns its staff's
  work accounts (#2926, ADR-0080); the airport is a client site the contractor
  serves.
- "One phone app per department" and "Department phone apps" now read as crew
  apps sold to any organisation. Hosts carry the customer's organisation in
  the path: `janitor.barrels.gd/<org>` and `bus.barrels.gd/<org>`, where `<org>`
  is the contractor. A `/gaa` path stays valid only where GAA itself is the
  customer.
- Staff sign in with a work account owned by their organisation, with an
  account switcher (#2925), rather than one personal Barrels ID.
- Bus gains on-demand trips with dispatch (#2934). Security and Maintenance
  apps stay later.

### Amendment (11 Dec 2026, Proposed, refs #2905)

Proposed for this section only; the owner accepts or changes the list in the
pull request. It applies decision 2 (the outbox) and does not change it. Each
staff screen is one of three kinds, by one test: a screen needs offline use when
the person records something at a moment and place that cannot be redone and
the connection is unreliable there. A screen that reads or decides on live
shared state is wrong when stale, so it says it is offline.
- **Works offline** (writes queue in the pwa-kit outbox, with a visible
  "waiting to send" count):
  - eRegister observation entry (the observation time cannot be re-taken; the
    hourly schedule continues without signal);
  - Janitor scan, photo and problem report (done in weak terminal signal; the
    photo is the proof);
  - Bus driver run events (done in the vehicle, where signal drops);
  - clock-in and clock-out on the Me tab (already in the outbox).
- **Shows the last copy, read-only**, labelled with when it was read: the
  worker's roster and the day's cleaning or run list. Nothing is edited offline.
- **Online only, with a clear offline message** (no stale data shown as
  current): HR, the Operations Center, the CAP desk and the aviation products
  desk.
- Each "works offline" screen needs its own storage decision before building
  (the Janitor app keeps only `sessionStorage` today). How long a queued
  observation may wait before eRegister refuses it is open; the pwa-kit limits
  (12 h pending, 24 h refused) are the starting point.
- Not measured: real signal on the apron and in the cargo area.

## Context

Grenada Airports Authority (GAA) runs the airports, and the Grenada
Meteorological Service (GMS) is its meteorological department. GAA wants three
things:
- its staff to use Barrels software every day;
- duty managers to see one live picture of the airport;
- weather to reach the people it affects.

On 7 Dec 2026 the repository had:
- **Backends, mostly without screens.** The operations log, incidents and cases
  had an API only. Janitorial and transport had admin screens in the GMS
  portal and nothing for cleaners or drivers.
- **Sample flights.** The MBIA flight board showed sample data.
- **Aviation products not issued.** METAR and TAF drafts were checked against
  the codes but never issued or sent. Aerodrome warnings did not exist.
- **Conflicting plans.** Plans disagreed on hosts, on where phone apps live and
  on whether HR is a Barrels product (fixed alongside this record).

**Outside practice (web research, 7 Dec 2026):**
- **Shared awareness suits a small airport, not full A-CDM.** ICAO's North
  American, Central American and Caribbean and South American regional offices
  found the European airport collaborative decision-making (A-CDM) model is not
  a direct fit for their regions. Airports without the traffic to need it should
  aim for shared situational awareness. Its milestone time names (scheduled,
  estimated and actual in-block and off-block) are still worth using.
- **An airport operations centre can be virtual.** EUROCONTROL describes it as
  physical, virtual or hybrid: a set of views and a duty log around a rolling
  operations plan, not a room of systems.
- **The airport's own records are the source of flight times.** Commercial
  flight feeds restrict display use. For example, FlightAware's premium licence
  bars commercial situational displays. The seasonal schedule plus locally
  recorded actual times are the reliable source.
- **Annex 3 sets the aerodrome met office's duties.** These are METAR and SPECI
  reports, the airport forecast (TAF) with amendments, aerodrome warnings and
  wind-shear warnings. Piarco issues SIGMETs for this airspace, so GMS receives
  them but does not write them.
- **ICAO is retiring the text code.**
  - IWXXM is the Standard for international exchange.
  - Exchange in the text code is planned to stop in November 2030.
  - New data services replace METAR and TAF from around 2030 to 2033.
  - Storing each product as structured data and rendering every format from it
    avoids a rebuild.
- **Annex 3 requires a quality management system.** Annex 19 protects safety
  data from voluntary reports, so reports must not feed discipline.
- **Fewer tools for frontline staff.** Deskless workers leave more often when
  they must juggle many tools (SHRM). Each worker should need one app.

## Decision

1. **Five front doors, one backend.** Each group of people gets its own front
   door, and every front door combines modules through their contracts
   (ADR-0077):

   | Front door | Who uses it | Host |
   | --- | --- | --- |
   | Met desk | Observers and forecasters | The GMS portal, `gms.barrels.gd` |
   | Operations Center | Duty managers and supervisors | `ops.barrels.gd/<org>` |
   | Department phone apps | Frontline staff | Department hosts (decision 2) |
   | Barrels HR | HR and managers | `hr.barrels.gd/<org>` |
   | Public sites | The public and passengers | Weather site, alert hub, MBIA site; a passenger app later |

2. **One phone app per department, each with the same Me tab.**
   - Janitor and Bus come first; Security and Maintenance follow.
   - Each is a Barrels product under `apps/pwa/<dept>`, sellable to any
     organisation (a cleaning company, a school).
   - The **Me** tab is built once in `packages/pwa-kit`: clock-in, my roster,
     leave, payslip (employees only), notices and warnings.
   - One Barrels ID signs a person into every app, so a worker installs only
     their department's app.
   - There is no single staff super-app.
   - Offline work goes into an outbox. Every punch, scan and trip event carries
     an idempotency key, the device time, the server receipt time and the
     location accuracy. The server is authoritative.
   - Location is read only at a punch or scan, never tracked in the background.
3. **Hosts follow ADR-0043.**
   - Each product has one barrels.gd host with the organisation in the path:
     `janitor.barrels.gd/gaa`, `bus.barrels.gd/gaa`, `ops.barrels.gd/gaa`.
   - An organisation's own domain (for example `gaa.gd`) is a paid add-on it
     can switch on later.
   - This replaces the `gaa-bus.barrels.gd` default in
     `docs/exec-plans/gaa-next-wave.md`.
4. **The Operations Center is a Barrels product, with GAA first.**
   - It is a desktop app (`apps/web/ops`) with a wall-screen mode. It replaces
     the planned status board (#1887).
   - Views: Now (flights, weather, active warnings and SIGMETs), ops log,
     incidents, cleaning status, buses, and staff on duty.
   - It reads a platform **ops picture**: a read-only summary kept up to date by
     events. It never calls every module on each refresh, and it keeps working
     when a module is switched off.
   - Airport-only pieces (flights, aviation weather) are optional modules, so a
     hotel, port or venue can use it without them. The owner confirmed the
     product direction on 27 Nov (#1904) and again on 7 Dec.
5. **The Met desk is the single producer of weather.**
   - A new product module, aviation met, owns:
     - the airport forecast lifecycle: issue, amend, cancel, one valid forecast
       at a time, and an optional second-person check (an organisation setting, off by default; #4115);
     - aerodrome warnings and wind-shear warnings;
     - the transmission log;
     - forecast verification records.
   - Products are stored as structured records. The text code, IWXXM and CAP
     are rendered from the same record.
   - Aviation met reads observations from eRegister through a contract, not an
     import.
   - SIGMETs from Piarco are received and shown, never written.
6. **Weather reaches operations as events.**
   - Every issue, amendment and cancellation is a typed event declared in the
     module manifest (ADR-0078), for example `aviationmet.aerodrome_warning_issued`
     (the plain `met.*` topics were removed on 10 Dec 2026). The
     outbox carries it.
   - The ops picture shows a banner and writes an ops log entry.
   - Department apps push the warning to the roles it names.
   - A public warning still goes through CAP approval (ADR-0023, ADR-0051).
   - Consumers tolerate repeats.
   - The existing direct import from incidents into weather products moves to
     a contract. Amended 7 Dec 2026 (#2888): that contract is a lookup,
     `src/aerodrome_reports.py`, which wxproducts registers from its manifest,
     not an event. Observations reach the store from outside the API, so no
     code here sees one arrive, and an incident can be reported long after it
     happened, so it needs the report from any past time. Issued products
     (warnings, forecasts) still travel as events (#2886).
7. **Flights becomes a light flight record.**
   - The `flights` module holds:
     - the seasonal schedule, imported in the airline industry's standard
       schedule format;
     - each day's flights;
     - actual times recorded at the airport.
   - Fields use the airport industry's semantic model names (ACI ACRIS) and the
     A-CDM time names.
   - A commercial feed only supplies estimates, and only under a licence that
     allows display.
   - Who records actual times (the duty desk or air traffic services) is open
     until January 2027.
   - Flight events drive the MBIA board, the passenger app, cleaning tasks and
     bus runs.
8. **One workforce core for employees and contractors.**
   - The platform `staff` module (#2879) holds units, positions, locations and
     employment.
   - Employees and contractor workers are both workers. Pay applies to
     employees only; contractors record presence and proof of work.
   - The clock-in terminal stays the official record, and phone punches need
     approval (ADR-0040).
   - An on-site push agent (the ADR-0056 pattern) replaces the manual terminal
     file import.
   - HrPlus stays GAA's payroll of record and receives an export.
9. **Safety reports have hard walls.**
   - `cases` is a platform module (ADR-0077, `src/module_layers.py`); ADR-0067's
     airport framing is read through that.
   - HR never imports `cases` or `incidents`, and a boundary test enforces it.
   - Confidential reports stay grant-only (ADR-0069), and every read is
     audited.
   - Retention is set per record type.
10. **One way to switch modules on.** Janitorial and transport move from their
    own building grants and global roles to organisation entitlements, like
    every other module. Their separate databases can stay. This follows the
    permissions-from-manifests slice of #2873.

## Options considered

- **One GAA Staff super-app with a home screen per role.** Rejected by the
  owner on 7 Dec. Barrels ID already gives one login. Separate department apps
  are sellable products, and each worker still installs only one app. The cost
  is that the Me tab must be shared code, which `packages/pwa-kit` provides.
- **Personal items (clock-in, roster, leave) only in the HR app or in Barrels
  Account.** Rejected, because a frontline worker would need two apps.
- **Organisation domains first (`janitor.gaa.gd`).** Rejected for now. These
  depend on GAA handing over the domain and would brand the apps as GAA's
  rather than Barrels products.
- **The Operations Center inside the GMS portal.** Rejected. The portal is the
  Met desk, HR is leaving it (#2273), and duty managers are a different group of
  people.
- **Full A-CDM, or a bought airport operational database.** Rejected. Both are
  sized for large hubs, and the existing modules cover what a two-airport
  authority needs.
- **The Operations Center calling every module directly.** Rejected. A
  read-side picture fed by events keeps working when one module is off and
  respects ADR-0077.

## Consequences

- Every front door must pass the 12-point production-ready checklist in #2872
  before it counts as deployed. Every piece moves up the evidence ladder:
  designed, built, deployed, piloted, accepted, operational.
- The pwa-kit Me tab becomes shared code that every department app depends on.
  Its changes need tests in each consuming app.
- New hosts need DNS, a monitor, a status-page component and a row in
  `docs/ports.md`. Ports 3061 and 3062 keep their numbers for `apps/pwa/janitor`
  and `apps/pwa/bus`.
- Aviation met adds regulated records: issued products, transmissions and
  verification. These need an append-only audit trail and retention settings.
- GAA and GMS must supply:
  - written pilot approval;
  - which phones staff will use;
  - access to the terminal data;
  - the seasonal schedule;
  - the aerodrome warning thresholds and recipients;
  - how forecasts reach air traffic services today.

## Build order

This is the order of 7 December 2026, kept as a record. Since 28 December 2026 the
order is in the [Scrum plan](../scrum.md#releases-ch-18-fixed-sprint-flexible-scope)
and its GitHub milestones.

| Sprint | Dates | Work |
| --- | --- | --- |
| Sprint 2 | 7–13 Dec 2026 | This record; documentation fixes; production baseline (#2872) |
| Sprint 3 | 14–20 Dec | Aviation met v1 (aerodrome and wind-shear warnings, transmission log); typed events and the ops picture; Operations Center v1; the Me tab, first in the Janitor app |
| Sprint 4 | 21–31 Dec | Janitor app (area scan with photo proof, problem reports); Bus app (driver runs, next bus); HR on `hr.barrels.gd/gaa` (#2273); terminal push agent; cleaning and transport on entitlements |
| January 2027 | | Flight record and a real MBIA board; forecast lifecycle with IWXXM output; passenger app |
| February–March 2027 | | Quality management records; safety management screens; WMO Alert Hub; inspections and work orders |
