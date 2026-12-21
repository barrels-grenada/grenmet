# GMS Weather Products & Services

Vocabulary for how Grenada Meteorological Service (GMS) products, hazard bulletins,
and CAP alerts relate — reconciling the codebase's flat `PRODUCT_KINDS` list
(`packages/gms/src/products.ts`) with WMO service categories and Impact-Based
Forecasting (IBF) practice.

## Language

**Scheduled Product**:
A product issued on a fixed, recurring time regardless of whether a hazard is
present — Morning/Midday/Evening Forecast, the 05:00 Marine Forecast
(`marine-forecast`) and the Tropical Weather Outlook. Identified in code by
having an entry in `ISSUE_TIMES` (the older Small Craft bulletin `marine` also
keeps a 05:00 entry). The monthly Climate Bulletin (`climate-bulletin`, issued
on the 15th for the previous month) is recurring but has no `ISSUE_TIMES` entry.
_Avoid_: routine forecast, PWS product (ambiguous on its own — see Service Categories)

**Hazard Bulletin**:
A product issued only when a specific hazard is active or expected, not on a
fixed schedule — the nine `BULLETIN_CATEGORIES`: Cyclone, Marine / Small Craft,
Flood, Thunderstorm, Wind, Heat, Dust, Coastal, Tsunami. Hazard Bulletins are
the GMS alerts, and since ADR-0051 they are green only.
_Avoid_: warning (that's the CAP Alert, not the bulletin), advisory (a `notice`
value *within* a bulletin, not the bulletin type itself)

**CAP Alert**:
The standardized, machine-readable alerting message (WMO/ITU Common Alerting
Protocol v1.2) that carries a yellow, orange or red warning. A forecaster
raises one from a green Hazard Bulletin with "Raise to warning" (ADR-0051,
`apps/api/fastapi/src/cap/escalation.py`), or authors one directly in CAP. It has
its own lifecycle (draft → submitted → approved → published → expired /
cancelled, per ADR-0023; the author may approve their own alert) and its own risk
vocabulary (Severity/Urgency/Certainty), separate from the source bulletin's
Likelihood/Impact/Response.
_Avoid_: warning, alert bulletin, CAP product

**Likelihood / Impact / Response**:
The IBF assessment vocabulary carried on Scheduled Products and Hazard
Bulletins, used to judge hazard severity before a CAP Alert is considered.
Likelihood: Very low / Low / Medium / High. Impact: Minimal / Minor /
Significant / Severe.
_Avoid_: severity — that's CAP's term, and only applies once a CAP Alert exists

**Severity / Urgency / Certainty**:
CAP's own risk vocabulary, set only on a CAP Alert. Severity: Unknown / Minor /
Moderate / Severe / Extreme. Urgency: Unknown / Past / Future / Expected /
Immediate. Certainty: Unknown / Unlikely / Possible / Likely / Observed.
_Avoid_: likelihood, impact level — those belong to the source bulletin's IBF
assessment, not the CAP Alert

**Warning Threshold**:
The decision point at which a Hazard Bulletin's IBF assessment gets escalated
into a CAP Alert. The CAP domain suggests a colour from the WMO impact matrix
(`src/utils/risk_matrix.py`, or an approved `ibf-<kind>` hazard profile); the forecaster
decides, and a colour that differs from the suggestion needs an override
reason. See "Warning Threshold" below.

## Service Categories (recommended, WMO-aligned)

- **Public Weather Service (PWS)** — Morning/Midday/Evening Forecast, Marine
  Forecast (05:00 daily), Tropical Weather Outlook, Climate Bulletin.
- **Disaster Risk Reduction / Early Warning (MHEWS)** — the 9 Hazard Bulletins
  (green GMS alerts) plus the "Raise to warning" path into a CAP Alert.
- **Aviation Meteorological Service (AeMS)** — TAF (`wxproducts/aviation`),
  METAR/SPECI (e-register).
- **Observation / Climate Data Service** — Hourly observations, SYNOP logging
  (e-register), NHC imagery ingestion (wxwatch). Feeds the categories above;
  not itself an authored public product.

**Publishing Lifecycle** (two state machines, by design):
GMS products (forecasts and Hazard Bulletins) are drafted as revisions and
published by the author, then withdrawn with a reason. CAP Alerts keep the
ADR-0023 approval gate (Draft → Submitted → Approved → Published → Expired /
Cancelled), which superseded ADR-0013's self-publish model; the author may
approve their own alert, and `cap.alert.publish_emergency` is the one audited
bypass.

**Review**:
An optional look a colleague can give a CAP Alert before it publishes,
recorded in the audit trail. Not required: one forecaster can approve and
publish an alert for GMS.

**Linkage** (what connects these products in code):
- **CAP or bulletin text → product**: the staff desk's CAP picker
  (`apps/web/gaa-admin/src/components/wxproducts/cap-forecast-picker.tsx`)
  copies a current CAP Alert's headline, description or instruction, or a
  published GMS bulletin's text, into the fields `capInsertTargets(kind)`
  returns (`packages/gms/src/products.ts`): the forecast `summary` (plus
  `dayNWeather` on Evening), the Marine Forecast synopsis, the Outlook's
  narrative fields, or a bulletin's synopsis, impacts and response, tagged
  with the source. Forecasts also import the alerts and warnings in force.
- **Hazard Bulletin → CAP Alert**: "Raise to warning" (ADR-0051) creates a
  pre-filled CAP draft that links back through the `GMS:source-bulletin-*`
  parameters. A CAP Alert authored by hand can still record its source in
  the free-text `note` field (ADR-0013 convention).
- **Lifecycle coupling (decided as forecaster practice, split by source
  category; nothing cascades automatically in code)**: withdrawing the
  source bulletin always means cancelling its linked CAP Alert. The
  reverse depends on what kind of product the CAP Alert came from:
  - **PWS-sourced** (Marine Forecast, a general forecast): cancelling/expiring
    the CAP Alert does **not** withdraw the source — it's a valid scheduled
    record regardless of whether the hazard it flagged is still live.
  - **Hazard-Bulletin-sourced** (Cyclone, Flood, etc.): cancelling/expiring
    the CAP Alert means withdrawing the source bulletin too — an event-triggered
    bulletin has no standing reason to stay public once the hazard it existed
    for has been called off.
  Publishing stays two independent actions either way: publishing the
  bulletin does **not** auto-publish its CAP Alert, and vice versa — a
  forecaster clicks Publish on each separately, possibly minutes apart.

**Warning Threshold** (decided: modular, not a hard gate):
No single system-enforced rule for when a bulletin's IBF assessment escalates
to a CAP Alert. The WMO matrix in `src/utils/risk_matrix.py` suggests a colour, and a
hazard may adopt its own grid through an approved `ibf-<kind>` hazard profile
(`src/hazard_library/ibf_suggest.py`, a platform module the CAP and wxproducts desks both read, ADR-0077); the suggestion guides but never blocks the
forecaster, who records a reason when choosing a different colour.

**Dissemination**:
How a Published product or CAP Alert reaches the public GMS website
(`apps/web/gms`) — **two separate channels**,
not one:
- **Product feed**: `fetchPublishedProducts` (`apps/web/gms/src/lib/products.ts`)
  reads FastAPI's public products endpoint and renders per-kind pages (e.g.
  `/marine/forecast` → `<PublishedProducts kinds={["marine-forecast", "marine"]} />`),
  each issue linking to `/weather/issued/{id}`. Covers every PWS product and every
  Hazard Bulletin — Published, currently valid, non-withdrawn only; a feed
  outage renders "cannot be retrieved," never a silent empty list.
- **CAP warnings feed**: `fetchActiveAlerts` (`apps/web/gms/src/lib/cap.ts`)
  reads `${CAP_API_URL}/api/cap/warnings` directly (a distinct public CAP
  endpoint) and drives `/alerts`, `/alerts/cyclone`, `/alerts/tsunami`,
  `/alerts/bulletins/[hazard]`, `/marine/small-craft`, the home page and the
  site-wide alerts panel
  (severity picks the banner level: Extreme/Severe → take-action, Moderate →
  be-prepared, else be-aware). Same "outage ≠ all-clear" rule.
- The two feeds stay decoupled: `docs/operations/gms-products.md` states that
  bulletins do not automatically create CAP messages, synchronize their
  statuses or contribute to CAP warning counts, and that nothing cascades
  automatically on withdraw or cancel. The lifecycle-coupling rules above are
  decisions for the forecaster, not automation in code.

**Hazard Bulletin Kind** (decided — no collapse):
The 9 event-triggered Hazard Bulletins stay distinct `ProductKind`s in code
(Cyclone, Marine / Small Craft, Flood, Thunderstorm, Wind, Heat, Dust, Coastal,
Tsunami), not one
kind parameterized by hazard type. Heat alone has a materially different
field shape (a heat-health assessment block: consecutive days, night
recovery, thresholds) that a generic collapse would either bloat everyone
else with or lose. `Hazard Bulletin` stays a **domain/service-category
grouping** (this glossary, `CONTEXT.md`) rather than a forced code merge —
the same relationship PWS already has to its distinct kinds.

More kinds are expected over time. "Modular" here means: adding a new kind
is a small, contained addition (a new `BULLETIN_CATEGORIES` entry + a new
`hazardDetails[kind]` field list, an `ISSUE_TIMES` entry only if it turns out
to be schedule-driven) — not a schema migration across every existing kind.
That's already the shape of the code today; the decision is to keep adding
this way rather than generalizing it away.

**CAP Hazard Taxonomy** (reference for future additions):
`HAZARD_GROUPS` in `apps/api/fastapi/src/cap/catalogue.py` defines the hazard
groups for CAP authoring (served by `GET /api/v1/cap/gms-catalogue`, which the
CAP desk reads through `src/lib/desk/cap/cap-hazards.ts`), spanning categories far beyond what
GMS bulletins cover today — Met and Geo (Tsunami, but also Earthquake,
Landslide, and Volcanic Activity, which names Kick-'em-Jenny explicitly),
plus Fire, Health, Env, Infra, Transport, Safety, Security, Rescue, CBRNE.
Not every Hazard Bulletin kind has its own `HAZARD_GROUPS` entry
(Thunderstorm and Wind share one CAP group). Any new Hazard Bulletin kind
should take its `event`/category naming from this existing list rather than
inventing parallel vocabulary — CAP is the broader, already-built taxonomy;
GMS bulletins are presently a subset of it.

## Open questions

- **Volcanic Activity, Landslide, and Earthquake already have CAP event
  vocabulary (`catalogue.py`) but no GMS Hazard Bulletin kind.** Kick-'em-
  Jenny alone makes Volcanic Activity a plausible near-term addition for
  Grenada specifically. Before adding any of these: is GMS the issuing
  authority for geophysical hazards, or does it only relay/co-publish from
  another body (e.g. the Seismic Research Centre, NaDMA)? That answer
  decides whether these become GMS-authored Hazard Bulletins at all.
- Per-hazard Warning Threshold tables (cyclone, marine, heat, etc.) don't exist
  yet — need to be drafted per hazard category before the modular framework
  has any real content.
