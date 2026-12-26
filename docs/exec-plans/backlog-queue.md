# Backlog queue: open issues and pull requests, in build order

**Status:** Reference order only; sprint capacity in [docs/scrum.md](../scrum.md) decides what is built (operating model v3, 14 Dec 2026)  
**Owner:** Barrels Grenada  
**Last updated:** 2026-12-11 (issues closed by 11 Dec ticked with their closing date and reason; earlier: 2026-12-02, #619 ticked, items closed or merged by 1 Dec ticked with their PRs, 29 Nov owner decisions recorded, #1643 replaced by #2159)

Owner instruction, 29 Nov 2026, was to implement and close every open issue and pull request. Since 14 Dec 2026 that goal works through sprint capacity: agents build only what is in the current sprint milestone (70% sprint goal, 20% factory track, 10% reserve), and this file is a reference order for refinement, not a queue to work through outside the sprint. Weekly sprints and the daily release train (since 2 Dec 2026) are in [docs/scrum.md](../scrum.md).

**How to use it**
- Take work from the current sprint milestone first; use this order only when refinement picks the next stories.
- Claim the issue before building (`docs/agents/workflow.md`).
- Land it through a PR into `dev`, then tick it here in the same PR (or the next one).
- When an issue is fully done, close it with a note naming the PR.
- Questions for the owner are collected in [Owner decisions](#owner-decisions), and actions only the owner can take are in [Owner actions](#owner-actions). Items that wait on them are marked **(owner)**.
- New findings made while building go into the right wave below, not into new issues, unless they need their own discussion.

Sizes: **S** under half a day, **M** 1-2 days, **L** 3-5 days, **XL** must be split first. Every issue was read in full and checked against `origin/dev` on 29 Nov 2026.

## Wave 0: close what is already done
Each is closed with a note giving the evidence.
- [x] #364 oversized modules: a duplicate of #1042, with its file list folded into it.
- [x] #976 oversized modules: reopened on 29 Nov by the codex-audit automation (16 source modules over 1,500 lines). The splits are wave 9 (#1042). Issue closed 9 Dec (as not planned).
- [x] #433 worktree removal: `scripts/agents/worktree-clean.mjs` exists.
- [x] #506 pnpm setup hang: `bootstrap-pnpm.sh` uses corepack with a timeout.
- [x] #591 lock-push gate: `.husky/pre-push` skips the gate for agent locks.
- [x] #722 SURFACE pins: all on dev.
- [x] #746 Trivy (Debian 12): the base image is now trixie, uv is fixed, and the remaining findings have no fix upstream.
- [x] #977 cleanup risks: reopened on 29 Nov by the codex-audit automation (6 TODO and FIXME markers). The one real marker left, TODO(ADR-0047) in `src/events/reminders.py`, waits on ADR-0047 occurrences. Issue closed 9 Dec (as not planned).
- [x] #1408 transitions decision: shipped (cab761eff, 22c4da808, #1426).
- [x] #1540 CI health report: stale weekly report.
- [x] #1976 release-plan decisions: recorded. Its three follow-ups are in Wave 4.
- [x] #1373 profile fundamentals: close once ADR-0058 is checked against the bullets. The build lives in #1654 and #1377. Issue closed 1 Dec (as done).
- [x] #1665 notifications stories: close after verifying 6.3 end to end. Issue closed 1 Dec (as done).
- [x] #1799 release pre-flight: confirmed that the skill reads dev CI; closed.

## Track U: upgrade everything (owner, 29 Nov: "everything upgrades")
Every JavaScript, Python, runtime, image and Action dependency goes to its latest version. Majors get a proper migration. Each group is its own PR. PRs that touch lockfiles or workspace files are owner-merge; `uv.lock` alone is not. Inventory on 29 Nov: 37 npm packages outdated (16 patch, 14 minor, 7 major) and 20 Python packages.
- [ ] U1 npm patch/minor: PR #2080 landed 11 of them (merged 29 Nov). The rest follow (excluding Biome and ultracite, which are U4). **(owner merge)**
- [ ] U2 Python patch/minor, plus fastapi 0.165 (cap raised): copernicusmarine, coverage, fakeredis, hypothesis, lxml, pydantic, pyotp, resend, ruff, scalar-fastapi, schemathesis, signxml. boto3 is held back by a dependency's pin; find which one.
- [ ] U3 Python majors, one PR each with the migration: httpx 0.29, SQLAlchemy 2.1, redis 8, sentry-sdk 3, stripe 17.
- [ ] U4 lint: Biome 2.6.9 and ultracite 8.3.1 (#2021). About 730 places: 673 `useImportType` autofixes, then CSS specificity, complexity, Tailwind order, formatting and nested ternaries by hand. The bump goes last.
- [ ] U5 npm majors, one PR each:
  - [ ] TypeScript 7 (`tsconfig*.json` edits are Ask first);
  - [ ] kubb 6 family (PR #2159, which replaces the closed PR #1643; #1859);
  - [ ] msw 3;
  - [ ] @testing-library/jest-dom 8;
  - [ ] graphql 17;
  - [x] posthog-node 6 (PR #1644, merged 30 Nov).
- [ ] U6 runtimes: Python 3.14.10; Node 26; pnpm; uv; Postgres and Redis images; Debian 13 images (#1437).
  - **(owner merge** for `package.json`, `.npmrc` and `pnpm-workspace.yaml`)
  - `turbo.json` and `tsconfig*.json` are Ask first.
- [ ] U7 GitHub Actions pins and Docker image digests; Traefik 3.8 is done (PR #1994, merged 30 Nov). **(owner merge)**
- [ ] U8 the other Python projects: geonetcast and weather collectors; vendored SURFACE stays pinned to upstream.

## Moonshots (owner, 29 Nov: goals that sound a little delusional)
Each starts by measuring today's number, then sets the target and reports honestly how far it got.
- [ ] M1 **100x faster.**
  - Measure: dev CI time to green, deploy time, API p95 per route, slowest page loads.
  - Then attack the biggest: CI path selection (#1634), changed-only deploy, SQL hot paths (EXPLAIN on the 20 slowest routes), cached public reads, smaller client bundles.
  - Target: CI under 2 minutes for a one-file change.
  - **(owner merge** for CI path selection and changed-only deploy: `.github/` and `scripts/ci/`)
- [ ] M2 **Delete half the codebase without breaking anything.**
  - Dead-code inventory: unused exports and files (TS), unreachable Python, retired routes and apps, duplicate helpers, old migrations squashed where safe.
  - Each deletion is proven safe by a callsite grep, tests and coverage, and is reversible through git.
  - **Each deletion batch is owner-approved before merge.**
  - Squashing old migrations is a destructive schema change: Ask first.
  - Target: 50% fewer first-party lines. **(owner: approve the dead-code tools, which are new dependencies)**
- [ ] M3 **Every bug we ever fixed becomes a property test.**
  - Mine every `fix(...)` commit and every closed bug issue.
  - For each, write a Hypothesis (Python) or fast-check (TypeScript) property that fails on the parent commit and passes after.
  - Target: 100% of fixed bugs covered, each checked against the old code. **(owner: fast-check is a new npm dependency)**
- [ ] M4 **Find every implicit invariant; prove it or find a counterexample.**
  - Sources: DB constraints, state machines (#1181), money and booking rules, erasure rules, permissions.
  - Write each as an executable property, checked with Hypothesis stateful testing.
  - Where it fits, a solver-backed proof of the invariant.
  - Each counterexample becomes a bug fix.
  - Target: a written, tested list of every invariant. **(owner: a solver such as z3 or CrossHair is a new dependency)**

## Wave 1: unblock the pipeline (PRs, CI and tooling)
- [x] PR #2080 npm minor/patch group (11 of 13), merged 29 Nov. #2021 (Biome and ultracite) stays open as U4.
- [ ] PR #2159 kubb client generator as one set (replaces the closed Dependabot PR #1643): a regenerated client and a drift check; fold in #1859 (the generated `index.ts` is over Biome's 1 MiB limit; the `biome.jsonc` change was approved on 29 Nov). **(owner merge)**
- [x] PRs #2059, #1644, #1994: merged 30 Nov. (#1994 is not on staging yet: after the next cut, confirm that the proxy starts with Traefik 3.8.)
- [x] #2076 flaky docs-gate password: S (PR #2082).
- [x] #2011 migration tests pin revision literals: S (PR #2082).
- [x] #2043 `check-api-breaking` prints "CI runs oasdiff" on success: S (PR #2082).
- [x] #2070 api-client `dist` missing in fresh worktrees (`prepare` build): S (PR #2082).
- [x] #1971 Codex instruction budget: make `format.sh` executable now; trim the root and bookings `AGENTS.md`. **(owner merge)** Issue closed 7 Dec (as not planned).
- [x] #2033 pre-push lints files the branch does not own: this unblocked pushing #1740 and #1668 (PR #2109).
- [x] #1720 husky wrappers in linked worktrees. **(owner merge)** Issue closed 7 Dec (as not planned).
- [x] #432 guardrail test against stray `@pnpm/exe` lock entries, plus a stack-doctor check: S. Issue closed 7 Dec (as not planned).
- [ ] #828 screenshot capture waits for hydration: S.
- [ ] #2026 `pnpm --dir` guidance and a resolved-root check: S. **(owner merge for the docs)**
- [ ] #490 skill-evals sampling and a clear worktree error: S.
- [ ] #2023 a cancelled Biome run reads as a failure (aggregate job). **(owner merge)**
- [ ] #2019 the base-image mirror only fetches what is missing. **(owner merge)**
- [ ] #816 mirror traefik, adminer, socket-proxy, postgres and redis to GHCR: M. **(owner merge)**
- [ ] #2069 content-collections globs in `biome.jsonc`: S. **(owner OK, Ask first)**
- [x] #2004 Dependabot triage tracker: closed 1 Dec; all seven Dependabot PRs are resolved.

## Wave 2: security and privacy
- [x] #2028 `erase_contact` re-applies today's rules (remove the early return): S (PR #2085).
- [x] #2002 mail paths with no organisation: docstrings, and verify the three worker paths: S (PR #2013; closed after the check on 29 Nov).
- [x] #1972 Studio wording for removed photos (PR #2087). Then #2014: refuse to serve unreferenced uploads (PR #2094). Then #2016: a written `*_file_id` convention and guard (PR #2089).
- [x] #1981 cross-business cap on emailed codes (about 10 per hour per address): S (PR #2086).
- [x] #2075 customers can turn off the reminder to book again (manage page, one-click link, RFC 8058): M (PR #2091).
- [x] #544 widen the `TRUSTED_WEB_SECRET` distinctness check: S. **(owner merge)** Issue closed 3 Dec (as done).
- [ ] #624 the agent-lock exemption checks for a parentless empty-tree commit: S. **(owner merge)**
- [x] #528 organisations low follow-ups (L2 test, 409 wording, superuser audit test): S (PR #2088).
- [x] #915 Traefik `aliasHeadersStrategy`: closed 29 Nov on the owner's decision, not configured (only Cloudflare reaches the origin).
- [x] #1287 surface requirements pinned by hash: S (PR #2104).
- [ ] #1657 domains and API review:
  - [ ] agent: route zoning audit and a higher HSTS setting (CSP enforcement on admin is done, PR #2152);
  - [x] **(owner)** unbuilt hosts, the www redirect and the hr 403: done 30 Nov with two Cloudflare Redirect Rules, documented in `docs/deployment.md` (#2174, #2191).
- [ ] #636 tropical systems: the separate permission and the append-only trigger are done (PR #2096, owner decision 29 Nov). A required reason on close and merge waits for the owner. **(owner decision, items 5 and 10)**
- [x] #2007 account deletion and business contacts is done (PR #2092, owner decision 29 Nov). Next: #1986 slice 2 (online buyers on contacts). Issue closed 29 Nov (as done).
- [x] #1629 the remaining raw-address stores, a 90-day outbound-email retention, and the deletion email (PR #2093).
- [x] #733 the low-severity gdal alerts in the offline receiver tooling: closed 1 Dec (dismissed with a recorded reason on 12 Nov).

## Wave 3: reliability
- [x] #2015 billing reminder stage marked before its mail is queued: M (PR #2095).
- [x] #2073 rollback preflight for the other databases (`core.sh`): M (PR #2120). Per-history lineage comes later.
- [x] #517 the Stripe call moves out of the drain transaction's locks: M (PR #2101).
- [x] #537 `seed_staging_demo` lock, verified-member check and scoping tests: S (PR #2100).
- [ ] #1147 migration lint (check overlap with `test_migration_safety.py`) and a restore-drill rehearsal: M.
- [x] #1144 agent half: `OnFailure=` on the collector, and per-feed stale checks: M. Issue closed 1 Dec (as done).
- [x] #627 marine 05:00 overdue-sweep coverage test: S (already on dev in c1076e534, 3 Nov; closed 1 Dec).
- [ ] #634 green-alerts web pre-check for the Watch/Warning notice kind: S.
- [ ] #1414 API consistency (pool options, token helpers, version, `lazy="raise"`): M.
- [ ] #367 suppressions audit, in batches: M.
- [ ] #1181 explicit state machines, the four open bullets: M.

## Wave 4: Bookings and Babydoll

Parked until after the GAA and GMS work. The Babydoll relaunch has no date (owner, 23 December 2026).

- [x] #1978 block a slot from the agenda: M (PR #2102).
- [x] #1977 import an external calendar's busy times (per provider; reason hidden): L. Issue closed 1 Dec (as done).
- [x] #1966 aborted view transition on the Studio booking page: S (PR #2105; closed 30 Nov).
- [x] #1377 remainder: Issue closed 1 Dec (as done).
  - [ ] configurable reminder lead time;
  - [ ] Studio customers list and basic reports;
  - [ ] guest-booking claim on sign-up (ADR-0058);
  - [ ] RSVP in the reminder.
- [ ] #2054 salon gaps (close the tracker at the end):
  - [ ] inspiration photo;
  - [ ] per-stylist prices;
  - [ ] processing time;
  - [ ] waitlist;
  - [ ] gift cards and packages (needs payments).
- [x] #1952 short booking references, plus Studio search; shorter guest links with legacy links still working: L, split. Issue closed 1 Dec (as done).
- [x] #1976 follow-ups: Issue closed 29 Nov (as done).
  - [ ] the reviews feature;
  - [ ] a test that an unknown business type renders;
  - [ ] the brand-contrast fallback check.
- [ ] #1669 Bookings stories BK-20, BK-23, BK-26, BK-33, BK-35, and the Studio bell. (BK-23 decided 29 Nov: staff work in their own diary only.)
- [ ] #1808 roadmap children, then keep it as the tracker until each is built.
- [ ] #2051 ADR for booking shapes, then capacity → at the customer's place → resource → stays → tables → queue. (Order approved 29 Nov; the queue waits for a client.)
- [x] #1975 Turnstile on public booking creation (PR #2097).
- [x] PR #1740 commerce slice 0: merged 30 Nov.
- [ ] PR #1668 WiPay is merged (30 Nov). Next: #1671 follow-ups and #1663 (close the tracker). **(owner: WiPay written confirmation; CodeQL MD5 decision)**
- [x] #1372 Fygaro / Republic ePay adapter. **(owner: merchant account)** Issue closed 1 Dec (as not planned).
- [x] #1670 Babydoll week-one watch; close around 5 Dec. **(owner: late-fee amount and deposit wording)** Issue closed 1 Dec (as done).

## Wave 5: platform
- [ ] #1651 and #1664 per-app subscriptions (audit, XCD presentment, invoice/bank transfer, per-business flag, live gate). (Decided 29 Nov: 7-day grace period, first month free.)
- [ ] #1658 Stripe Connect follow-ups: items 4, 5 and 7, plus the docs half of 6. **(owner: item 3)**
- [ ] #1660-#1662, #1666, #1667 requirement stories: file each remaining story as a child, build it, close the umbrella. (Decided 29 Nov: the level is platform-wide, and the retention periods are in [Decided 29 Nov](#decided-29-nov).)
- [ ] #1655 admin roles and keys, step-up MFA, second approver, health cards, people tools. Then #1656: move screens out of the GMS portal (one host at a time). **(owner: Cloudflare Access, DNS)**
- [x] #1335 account app: storage origin in CSP `img-src`, a shared `/api` proxy package, moving pages from auth. **(owner: production secret; the Cloudflare origin script already covers `account.barrels.gd`, which answered 307 to sign-in on 1 Dec)** Issue closed 7 Dec (as not planned).
- [x] #1654 game-style account page (level/tier API): L. Issue closed 3 Dec (as not planned).
- [ ] #1900 organisation data export (per-domain registry, async job, signed download): L.
- [x] #960 passkeys (dependencies approved 8 Nov): L. Issue closed 9 Dec (as not planned).
- [ ] #1901 Microsoft organisational sign-in: ADR first. **(owner: Entra app, GAA IT)**
- [x] #1761 HR app additive routes: S (PR #2108).
- [ ] #990 payroll bank account numbers (encrypted, payroll-only, audited): L. **(owner: new encryption key secret)**
- [x] #1623 Events organiser links and Settings page: M (PR #2137).
- [x] #916 `orders_pending` in the Events cancel summary: S. Issue closed 6 Dec (as done).
- [x] #810 events category clearing and the duplicate `access` parameter. (Decided 29 Nov: a category can be changed but not cleared.) Issue closed 1 Dec (as done).
- [ ] #1317 long jobs report progress and can be cancelled: M.
- [x] #1319 user-guide screenshots from a list: S. Issue closed 1 Dec (as done).
- [x] #1688 production site audit: file the remaining ~10 items as children. **(owner decision: docs quickstart)** Issue closed 7 Dec (as not planned).
- [ ] #1149 CMS and GMS admin in sync (ADR, issue slots, pictures, `full_name`, pin-until): L.
- [ ] #1150 GMS homepage design pass. **(owner: first area; skill edits are owner-merge)**
- [ ] #1197 GMS products review remainder (audit D/E/F, stale-data labels, permanent URLs, moon fields): M.
- [ ] #1721 HR sign-in and CAP desk cutover deploy wiring. **(owner merge and HR secret)**
- [x] #1703 Printix scanner error reporting. (Decided 29 Nov: our own FastAPI client-error intake.) Issue closed 1 Dec (as done).

## Wave 6: GMS, CAP and weather
- [x] #909 edit and delete predefined areas: S (PR #2106).
- [x] #910 share buttons on public alerts: S (PR #2107).
- [x] #912 webhook management: M (PR #2111).
- [ ] #907 per-channel delivery view and republish: M.
- [ ] #1308 OASIS event terms and icons, behind a flag: L.
- [ ] #911 basemap on the static warning image. (Decided 29 Nov: self-hosted map tiles; state the tile source and download size before fetching.)
- [ ] #991 Weather records page from eRegister monthly statistics: L. Then #992: Climpact indices (precipitation → temperature → percentile). (Baseline decided 29 Nov: 1991-2020.)
- [ ] #632 eRegister speed-ups, a per-station aerodrome setting and a shared METAR parser. **(owner: WMO/ICAO documents for the table check)**
- [ ] #1259 testing plan phase 2: soft-404, CAP, product and HR-inbox journeys; axe on staff pages; MSW pilot. (the `STAGING_E2E_*` secrets exist, checked 8 Dec 2026)
- [ ] #1311 WMO delivery figures for 78958; #1309 missing-hour view; #1492 TAF to IWXXM: M-L each.
- [ ] #1314 on-site push agent (ADR reusing ADR-0060), then #1315 setup codes: XL, split.
- [ ] #913 CAP to WIS2, after #928. **(owner: droplet and station ID)** Also #914 CAP signing. **(owner: certificate)**
- [ ] #1310 automatic value checks. **(owner: Met office thresholds)**
- [x] #619 SURFACE and 78958 identifier: owner decision 29 Nov 2026, eRegister publishes 78958 (#2221).
- [ ] #1313 the AWS CSV comparison is still open. **(owner: GMS answers)**
- [ ] #918 CAP desk acceptance, and #1918 the escalations 404. **(owner: sign-in run)**

## Wave 7: airport operations programme (#1873, ADR-0067)
Check first whether the airport-ops session is still building these. The last landing was #2041 on 28 Nov. Follow the programme's phase order:
- [ ] #1875 ops log: category notifications, structured fields and the shift handover PDF.
- [ ] #1876 incidents: the public report form.
- [x] #1877 cases: anonymous concern form, reminders and plan approval. Issue closed 1 Dec (as done).
- [ ] #1884 contact groups, then #1885 operational alerts (push and email only: no text messages, #1902), then #1886 bulk email.
- [ ] #1880 work orders and assets (XL, split), then #1881 inspections, then #1882 QR codes.
- [ ] #1878 hazards, indicators and audits; #1879 programmes.
- [ ] #1883 configurable forms and permits; #1892 public request forms (split); #1893 surveys.
- [ ] #1888 passes (split); #1889 parking permits; #1890 training matrix; #1891 staff portal.
- [ ] #1894 purchase orders; #1895 NOTAM requests; #1896 wildlife; #1897 runway condition reports; #1887 status board.
- [ ] #1898 tenancies, then #1899 board portal (after controlled documents).
- [x] #1902 text-message alerts, and #1903 persons of interest: closed 1 Dec on the owner's decision, neither for now.
- [ ] #1873 tracker: close when its children are done.

## Wave 8: delivery speed and operations
- [ ] #1634 with #1239 folded in: fastest safe path (path-based selection, auto staging on green dev, release command, auto rollback, changed-only deploy). **(owner merge for each workflow)**
- [x] #750 remaining time-to-green levers, and #1141 staging on every merge. **(owner: secrets, GitHub App, rulesets)** Issue closed 1 Dec (as not planned).
- [ ] #1437 toolchain upgrades in three groups, with #1427 folded in for the Debian 13 and Docker cache work. **(owner: remote branch deletion; `turbo.json` is Ask first)**
- [x] #1416 tiered backup retention, with the WAL-G work (PR #2128).
- [x] #2073 later half: per-history lineage. Issue closed 30 Nov (as done).
- [x] #2003 hook-enforced agent-rules lane (closed 3 Dec, not planned); #2001 and #2018 heavy wrapper; #2022 review dispatch; #1944 CodeRabbit decision. **(owner: hooks and home scripts)**
- [ ] #2025 tracked release notes; #1617 factory hook gaps. **(owner: hooks and home scripts)** Both still open.
- [x] #1839 move to the barrelsgd organisation. **(owner, after 5 Dec)** Issue closed 9 Dec (as not planned).

## Wave 9: large refactors
- [ ] #1042 one pure-refactor PR per file, each with `API-Contract: unchanged`:
  - [ ] `payments/service.py`;
  - [ ] `cap/service.py`;
  - [ ] `events/router.py`;
  - [ ] bookings `schemas.py`, `router.py` and `service.py`;
  - [ ] `eregister/rules.py`;
  - [ ] `hr/payroll/service.py`;
  - [ ] `product-desk.tsx`;
  - [ ] `booking-flow.tsx`.

## Owner actions
The single list of what needs the owner is the owner checklist, #3100 (9 Dec 2026 sweep). Use it rather than this section. Items below that were closed by 8 Dec 2026 are removed: #1200, #2034, #1143, #1144, #932, #1856, #644, #645, #859 and #1371. #1688 and #1944 are closed too and are removed from the decisions table.

Still open on 8 Dec 2026, kept as a pointer only:
- #1427 delete three superseded remote branches; #1582 maintenance variables; #1441 sudoers rule.
- #646-#648 read-only inputs for the daily audit: telemetry, secret-expiry list, backup listing.
- #935 authenticator enforcement; #936 Stripe live webhooks and the backfill.
- #379 HR acceptance journeys and GAA HR inputs; #937 payroll questions to GAA; #934 lawyer review of the privacy page and terms.
- #929 GeoNetCast receiver access; #931 Meta setup; #928 wis2box droplet and station ID; #914 CAP signing certificate; #1310 and #1313 Met office answers.
- #1251 log retention choice; #1240 GMS menu questions; #1318 data retention table.

## Owner decisions
Each has a recommendation. They are asked in rounds while building, in the order of the waves above. Answers are recorded on the issue.

| Issue | Question | Recommendation |
|---|---|---|
| #1839 | When to move to the barrelsgd organisation | After 5 Dec |
| PR #1668 | WiPay MD5 (CodeQL) and live approval rules (the PR merged on 30 Nov) | Accept MD5 as provider-mandated; live approval needs a webhook secret and the owner |

### Decided 29 Nov
Each answer is from the owner's 29 Nov 2026 decision comment on the issue (for #915 its closing comment, for #2069 the comment on #1971).
- #2007 account deletion and business contacts: each business keeps the contact under an anonymised handle, and the deletion page offers an opt-in "also ask businesses to erase my details". Built in PR #2092.
- #1975 Turnstile: always required on public booking creation. If Cloudflare cannot be reached, accept the booking only after a verified emailed code; keep an emergency environment switch. Built in PR #2097.
- #1629, #1666, #1318 retention: queued and sent mail 90 days; event records 2 years; audit log 7 years; newsletter subscriptions and pending invitations erased when an account is deleted; legal and financial records as the law requires. #1318 also: write the data-protection statements before selling outside GAA (Bookings, then Events, then HR); the owner approves each.
- #1971 Codex instruction budget: trim, and keep the 65,536-byte ceiling; detail moves into docs with one-line pointers.
- #1859, #2069 `biome.jsonc`: both edits approved. For #1859, raise `files.maxSize` to 4 MiB for `packages/api-client/src/gen/**` only, then reformat the generated client once.
- #915 Traefik header aliases: not configured, because only Cloudflare reaches the origin; closed.
- #636 tropical systems: each action needs its own permission: `wxproducts.systems.manage` renames or links NHC ids, `wxproducts.systems.merge` merges, `wxproducts.systems.close` closes or reopens (split on 11 Dec 2026, #3424); the audit trail stores the user id and looks the name up when shown.
- #810 event categories: a category can be changed but not cleared.
- #911 CAP basemap: self-hosted map tiles under the warning image; the builder states the tile source and download size before fetching anything.
- #992 Climpact baseline: 1991-2020 (or the longest complete 78958 record if shorter). Start with the extremes: hottest day, coldest night, wettest day, total rain, dry spells.
- #1661 levels: the level is platform-wide; points stay per business; no ranking by spend.
- #1664 subscriptions (decided under #1651): 7-day grace period, first month free, one plan per app, no proration at first.
- #1669 BK-23: a staff member works in their own diary only (sees and enters their own bookings); owners and admins confirm and cancel.
- #1703 Printix scanner errors: our own rate-limited FastAPI error intake; no new dependency, no scanned values leave the phone, and offline reports older than a day are dropped.
- #1856 Sentry cron seat: move the one seat to the outbox drain (done 29 Nov) and add a free Better Stack monitor on the freshness endpoint; no paid seats.
- #1251 container logs: keep raw container logs on the servers and raise their retention; revisit a log service once monitoring is on.
- #2051 booking shapes: write the decision record first, then build group capacity, at the customer's address, resources, stays and tables, then the queue (only when a client needs it).
- #1902, #1903: no text-message alerts for now (push and email only); no persons-of-interest list unless GAA gives a written legal basis. Both closed 1 Dec.
- #2022 reviews: builders hand back with a "needs review" state; the coordinating session runs a fresh-context reviewer.
- #2025 release notes: tracked in the repository under `docs/releases/`.

#733 (gdal alerts) needed no decision: the alerts were dismissed with a recorded reason on 12 Nov, and the issue closed on 1 Dec.
