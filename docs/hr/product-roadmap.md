# HR product roadmap

**Status:** Proposed roadmap. Direction and sequencing are Barrels' proposal; the client has not accepted them.  
**Owner:** Barrels Grenada engineering, for GAA/GMS  
**Last updated:** 2026-12-12

GAA is the client and the proving ground for a Barrels HR and staff platform.
GMS is GAA's meteorological department and the first pilot. The platform is meant
to grow into operations: the roster is the single source of truth that attendance,
leave and, later, ATS, Security, Janitor and Bus read from
([ADR-0009](../adr/0009-gaa-staff-platform.md)). This roadmap records what is
built, what is missing and the order to close the gaps. It does not approve policy,
establish deployed behaviour or claim institutional acceptance.

## Where we are

**Built and tested in FastAPI (`apps/api/fastapi/src/hr`):** organisations,
departments and grades; employment records; scoped department authority and staff
delegation; a leave ledger with reconciliation and reversal; absentee reports; shift
exchange; roster catalogue, periods, assignments, import, publish and revisions;
per-shift attendance with corrections; timesheets; daily status reports; parking
permits; training records; employee documents; signed Python PDFs; and the approval
workflow engine with audit. See [end-to-end alignment](end-to-end-alignment.md) for
slice-by-slice evidence.

**Also built since 2026-10-15:** the roster rules engine (#380; a break needs a
supervisor's recorded reason, see [roster rules](roster-rules.md)); a token-based
phone clock-in; import of the time-clock terminal's punches from a file export (ADR-0040); payroll (gross pay, deductions and payslips, in `src/hr/payroll`); and a CSV import of opening leave balances.

**Not found in the docs or the model list** (code not exhaustively read): skills or
competency gating on the roster; overtime approval; open-shift claiming; onboarding and separation
checklists; position or establishment control; performance or appraisal features;
recruitment; a mobile-first staff view; and reporting beyond the dashboard
and `/hr/reports`.

**Existing client systems.** The client runs its own HR and payroll system and a
wall-mounted attendance terminal. Their details (vendor, formats, ownership) are
client-internal and kept out of this repository; confirm them with the client's HR
team before any integration work. Nothing here has been verified against those
systems.

**Programme focus:** the
[client programme plan](../portfolio/gaa-gms-client-programme-plan.md) puts staff
onboarding and the HR foundation first, with Transport and Janitor queued behind the
HR release gate.

## Where this fits

The gap this platform fills is an HR system whose roster understands qualifications
and agreement rules, which general HR portals and shift tools do not. Frappe HRMS is
AGPL-3.0: borrow design ideas, not code.

## Direction and system of record

Barrels' proposed direction, set by the project lead on 2026-10-16 and **not yet
agreed by GAA**:

- **Our system becomes the official record** for leave, overtime and hours worked,
  starting with the GMS pilot.
- **GMS is the only pilot** until it is accepted.
- **Long term, it may replace the client's current HR system**, with payroll last.

This is a large change for a client that already pays staff through its current HR system. Until the client's HR
and payroll owners agree in writing, treat it as a proposal and keep the current system
authoritative for anything that affects pay. Two official records for the same fact
would be worse than either alone, so each fact needs exactly one owner at every
stage:

| Fact | Owner during pilot | Owner after cutover |
| --- | --- | --- |
| Leave balances and requests | Our system for GMS staff, once HR signs the opening balances | Our system |
| Attendance (arrival and departure) | The terminal feeds the current HR system; ours ingests the same punches | Our system |
| Overtime approval | the current HR system | Our system, after the rule engine is trusted |
| Payslips, tax and payroll | the current HR system | the current HR system until a payroll phase is agreed |

A cutover needs three things first: the client HR's written agreement, signed opening
balances, and a reconciliation report showing our figures match the current HR system for a full
pay period.

## Roadmap

### Phase 0: prove what exists and settle ownership (now)

- Get the client HR's agreement, in writing, on the direction above and on the fact owners.
- Obtain HR's signed opening balances and load them with the balance import; the
  open policy rows hold provisional defaults in [policy rules](policy-rules.md).
- Find out who owns the current HR system and the terminal, whether the terminal is
  networked, and how its punches reach the current system.
- Run host-browser acceptance on leave, absentee, exchange, attendance and
  timesheet, daily status and parking, using [operator acceptance](operator-acceptance.md).
- Fix the 5 failing tests in `components/hr/hr-pdf-preview.test.tsx` (jsdom
  `Blob.stream`; not confirmed on a clean `dev`).
- Release to staging and run a disposable staff-to-approver journey with negative
  cross-department checks.

Exit: HR has signed the direction and the opening balances, and pilot users complete
journeys unaided.

### Phase 1: roster rule engine (built, #380)

Built with the rules the owner confirmed on 2026-10-31, all on
by default and editable per organisation and department: consecutive shifts and days
off, daily and weekly hours, weekends off, 7 days' notice, overtime hours by rate
band, and per-employee coverage by the agreed terms. Checked at publish, published-roster edits,
exchange approval, leave and absence cancellation, and timesheet and attendance
approval; a break needs a supervisor's recorded reason. See
[roster rules](roster-rules.md), including the owner's decisions of 31 Oct 2026.

Exit: seeded violations are caught on every path (tests). The owner settled the open
readings on 31 Oct 2026 (unpaid M and E meal break, holiday overtime, notice exemption
for agreed exchanges); see [roster rules](roster-rules.md).

### Phase 2: attendance from the existing terminal (replaces the old clock-in phase)

The earlier plan assumed we would capture punches ourselves. The client already has a
terminal, so the job is to ingest its punches into the existing attendance record.

- Start with a file import (USB or the current HR system export) that maps a terminal user ID or
  card number to an employee and matches each punch to the rostered shift. Anything
  unmatched goes to a review list; nothing is auto-approved or invented.
- Read live from the device only if it is networked, and only after approval of any
  new Python dependency.
- Check the device clock; a wrong device date makes every punch wrong.
- Keep the token-based phone clock-in as a secondary route for places without a
  terminal.
- Add a reconciliation report comparing our hours with the current HR system for the same period.

Exit: one pay period of GMS punches matches the current HR system after review, and hours are
counted once across D, M/E and N reports.

### Phase 3: lifecycle, starting with probation

- Probation confirmation and extension workflow from the recorded service facts,
  with the agreed notice consequence flagged.
- Onboarding and separation checklists as workflow templates (asset issue, access
  grant and revocation, exit leave-balance statement).
- Transfers and promotions with history.

### Phase 4: leave and overtime as the official record for GMS

- Leave reconciliation report against the current HR system (format-agnostic comparison).
- Overtime requests, approval and notices, replacing the current system's overtime feature for
  GMS once the rule engine has run clean for a period.
- Export for the current HR system to take in whatever format its import accepts, so payroll keeps
  running while HR moves over.

Exit: a full pay period where the current HR system and our system agree and HR approves the
cutover for GMS.

### Phase 5: competency and qualification layer (held)

Training each department or position needs, the matrix, reminders to the person and the
supervisor, and read and sign exist (#1890, `docs/hr/training-records.md`). GAA still
defines which qualifications each role needs. Records are free text and do not certify
operational competency; training sessions and rostering eligibility are not built.
Needed for ATS before it joins the pilot.

### Phase 6: second department, reporting and wider rollout

- Add Security as the second 24/7 department, then ATS after Phase 5.
- Report pack: leave liability, absence patterns, overtime exposure, training and
  licence expiry, headcount by department.
- Position and establishment control only if the client wants it.
- Audit exports. The isolation audit remains a precondition for any
  multi-organisation use.

### Phase 7: operations bridge and, later, payroll

- Expose roster and attendance as a read API for ATS, Security, Janitor and Bus.
- Open-shift claiming and a mobile-first staff PWA (mutations stay online-only per
  ADR-0009).
- Payroll replacement is a separate agreed phase, not assumed: it touches tax,
  deductions and legal reporting and needs the client payroll team's involvement.
- Optional later: a self-service assistant, and roster suggestions once the rule
  engine is trusted.

## Open questions for the client

1. Will the client's HR and payroll owners agree in writing to our system being the
   official record for the pilot department's leave, attendance and overtime, and to
   what cutover test?
2. Who owns the current HR system and the terminal, and who can approve an export or a
   connection?
3. What does the current system apply on its own (grace periods, overtime thresholds,
   break deductions)? Our rules must match or deliberately replace them.
4. Written rest, hours and overtime terms, and the maternity eligibility and
   sick-leave rules in [policy rules](policy-rules.md).

## Constraints

Python dependencies, new npm packages and changes to `turbo.json`, `biome.jsonc` or
`tsconfig*.json` need approval first, as do breaking API changes, destructive
migrations and wider permissions. Each slice ships with tests and goes through the
`api-change` and `gaa-admin-change` skills. CI green is not institutional acceptance.
