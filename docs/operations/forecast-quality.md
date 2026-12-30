# Public forecast quality and WMO guidance

**Status:** Implementation audit; operational definitions pending GMS approval

**Owner:** GMS (forecast practice); maintained by Barrels Grenada

**Last updated:** 2026-12-29

Scope: morning, midday and evening public forecasts in the weather-product desk.
This audit distinguishes editing checks, publication review and verification
against observations. Passing validation establishes usable content; it does
not establish forecast accuracy or WMO conformity.

WMO distinguishes mandatory standard practices, recommended practices and
implementation guidance. Applicable requirements depend on the service and
product. Public narrative forecasts must not be treated as METAR/TAF, BUFR or
IWXXM messages merely because they share weather variables. See WMO's
[Standards and Recommended Practices](https://wmo.int/about-us/governance/technical-commissions/standards-and-recommended-practices).

## Implemented safeguards

| Concern | Current behavior and evidence |
| --- | --- |
| Identity and coverage | FastAPI stamps the authenticated forecaster and fixed Grenada, Carriacou and Petite Martinique coverage. Client values are not trusted for identity. |
| Time | Grenada UTC−04:00 is explicit. Scheduled issue times are 07:00, 12:00 and 18:00; validity and evening dates are derived from the selected issue date. These are GMS schedules, not WMO-prescribed hours. |
| Numeric content | Non-finite and malformed numbers are rejected. Probability fields are bounded 0–100; wind, waves, swell and tides have defensive domain ranges. These bounds are application checks, not WMO thresholds. |
| Consistency | Minimum must not exceed maximum for temperatures in every period, wind speeds and wave heights. Gusts cannot be below entered sustained wind speeds. Evening structured parameters are checked per day, including days hidden by the editor tabs. |
| Units | Editor mph/ft values convert to canonical knots/metres; temperature remains Celsius. Untouched values retain their precision. Units stay explicit in the text summary; existing PDF layouts are retained. |
| Publication | Incomplete drafts are allowed. Validate and preview checks the complete normalized product; publishing revalidates it, checks authorization and requires human review. Edits invalidate the browser's review approval. Expired products cannot be published. |
| Traceability | Saved revisions preserve content, actor, action, time and revision note. Draft changes do not replace the public snapshot. Conflicting revisions are rejected; withdrawal retains history. Scheduled issue time and actual publication time are separate. |
| Preview integrity | Live text follows current values. PDF rendering is explicit, and a retained older PDF is marked when changes are pending. Rendering success grants no publication readiness by itself. |

Backend evidence is in `validation.py`, `units.py` and `service.py` under
`apps/api/fastapi/src/wxproducts/`; regression tests are in
`apps/api/fastapi/tests/wxproducts/`. Editor, conversion and review tests are in
`apps/web/gaa-admin/src/components/wxproducts/` and `src/lib/wxproducts/`.

## Operational definitions still needed

GMS must approve and document the meaning of rain chance: the event threshold,
location or area and accumulation window. Do not infer it from percentage area
coverage or import another country's precipitation threshold. WMO guidance calls
for clearly defined probabilities and language that users can interpret:
[Communicating Forecast Uncertainty for Service Providers](https://wmo.int/resources/bulletin/vol-57-4-2008/communicating-forecast-uncertainty-service-providers).

The same review must establish temperature location and extrema windows,
wind averaging period and reference height, gust duration, wave-height meaning,
tide station and vertical datum, and the date/location for sunrise and sunset.
Astronomy times currently remain legacy text; they are not checked against an
astronomical calculation. Tide heights cannot be scientifically verified without
a datum. Sea-state categories do not justify forcing a wave-height range without
agreeing whether that height describes wind waves, swell or combined seas.

WMO's [Marine Services FAQ](https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/marine-services/frequently-asked-questions)
recommends wave heights for forecasts rather than relying on sea-state categories.
The current forecasts include quantitative wave-height fields alongside the
categories; the category reference follows code table 3700. GMS should confirm
the height definition and operational wording before adding cross-field limits.

## Verification against observations

GMS confirmed that public forecast minimum/maximum temperatures describe
national conditions, not MBIA-specific predictions. The first planned observation
point is MBIA, using approved manual station records supplied through eRegister
once that work is ready. eRegister is still under development; this audit does
not establish a functioning observation feed or change its implementation.
Station comparisons must explicitly identify their representativeness limits;
do not relabel the national forecast as an MBIA station forecast. Hourly METAR
temperatures must not substitute silently for recorded daily extremes.

The system exposes legacy observations and immutable forecast revisions, but
does not yet match public forecasts to observations or produce accuracy/skill
scores. Available observation provenance does not itself establish measurement
quality. WMO supports objective, consistent verification and retaining results
to identify improvements. Its centre-specific verification procedures are not
automatically requirements for this public forecast editor. See
[WMO Forecast Verifications](https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/wmo-integrated-processing-and-prediction-system-wipps/forecast-verifications)
and [WIPPS](https://community.wmo.int/site/knowledge-hub/programmes-and-initiatives/wmo-integrated-processing-and-prediction-system-wipps).

A future verification implementation needs a GMS-approved observation source
and matching specification first. Match the forecast revision actually issued
before the event to its location, variable, units, validity window and lead time.
Late publications or revisions must not create retrospective skill. Preserve
observation source, quality flags, matching decisions and excluded/missing data;
missing observations are not zero rainfall or a correct forecast.

Candidate methods for operational review include temperature bias/MAE/RMSE,
rain-probability Brier scores and reliability diagrams, and categorical event
contingency tables. Method selection, event definitions, reference forecasts,
sample-size reporting and uncertainty must be agreed before implementing or
publishing scores. Report results by product, period, lead time and location;
MBIA station results alone cannot substantiate national forecast accuracy.
No acceptance targets or skill scores are introduced by this audit.

### First slice: MBIA daily scores (#4102)

A nightly job (`score_forecasts`, 02:20 Grenada) matches each day's published
forecast from 1 January 2027 onward to the approved eRegister record at MBIA (78958)
and stores both sides. The org route `GET /forecast-verification/org/mbia` returns the days and the measures.
GMS Admin shows them at `/forecast-verification`. Nothing is public, and no result
names a forecaster. Provisional, pending GMS approval of the definitions above.

Day 1 uses the last version of the evening outlook saved before midnight. Tonight uses
the last version saved before 20:00: a small correction after 18:00 counts, a change after
the event does not. An outlook first published after 20:00 gives Tonight no score. A forecast day runs from 07:00 to 07:00. A forecast temperature outside
-10 to 50 degrees counts as not given; publishing asks for one within it. The accepted
reading of an hour counts until a correction of it is accepted.

| Element | Forecast | Observation (`accepted` readings only) |
| --- | --- | --- |
| Maximum | `day1Max` | Recorded maximum of the day, from the 14:00 report on; an earlier one repeats the day before |
| Minimum | `day1Min` | Lowest from 07:00 to 07:00, using the minimum reported at 08:00 the next morning and the readings in the window |
| Minimum of Tonight | `minTemperature` | Lowest from 18:00 to 07:00 before the day, using the minimum reported at 08:00 and the readings in the window |
| Rain, yes or no | `day1RainChance`: Medium or High, or 50 % and over, is yes | 24 hour total read at 08:00 the next morning, yes from 0.2 mm. It covers 08:00 to 08:00 and shares 23 of 24 hours with the forecast |
| Wind speed | Upper end of the range, or the single value | Highest of the hourly readings (ten minute means) after 07:00 up to 07:00 |
| Wind direction | `day1WindDirFrom` to `day1WindDirTo` | Mean direction of those readings, weighted by speed |

The range describes the stronger wind of the day and the nights are calmer, so a
mean of 24 hours would make a good forecast look too strong. Wind counts on days
with at least 18 approved hours, direction only above 5 knots and when the hours that
have a direction carry at least half of the day's wind, counted by speed. "Variable" and gusts
are not scored: a gust that was not keyed is not a day without gusts.

The 08:00 report gives one minimum for 12 hours, so a low between 07:00 and 08:00 counts
too. That is rare: the low normally comes before sunrise. The forecast day needs at least 18 hourly temperatures.
It can also use a minimum from the 20:00 or 02:00 report if that minimum is below
the starting morning's report, which puts it inside the forecast day. A missing
or uncertain reading leaves the score blank. Wind scoring waits until the window
closes. The desk shows the approved hours while it is open. Days 2 to 4 are
outside this scoring method.

| Measure | Definition | Source |
| --- | --- | --- |
| Mean error (bias), mean absolute error, root mean square error | Of forecast minus observed | WMO/TD-No. 1023, 4.3.1 |
| Share within 2 °C | Days within, of days scored | WMO/TD-No. 1023, 4.3.1 |
| Share within 5 knots, or 20 degrees of the sector | The same | ICAO Annex 3, Attachment B, as for the TAFs; written for aviation, here a choice |
| Hit rate, false alarm ratio, critical success index, frequency bias | From the rain table | WMO/TD-No. 1023, 4.3.2 |
| False alarm rate, Peirce score (Hanssen and Kuipers) | False alarms of dry days; hit rate minus that | WMO joint working group |
| Skill against persistence | 1 minus our mean absolute error over that of persistence | ECMWF, Nurmi 2003 |

Maximum temperature persistence is the maximum of the issue date, also when its last
report came after the forecast: the heat of the day is over by then. The other baselines use the night that ended on
the issue date and the 24 hours of minimum, rain and wind that ended that morning. Both are compared
over the days that have both. Climatology needs the official normals. Each measure
carries its number of days and is marked below 30.

The job scores the last 100 days again every night, so a late approval counts, and days
from before the job ran are scored too: both sides are read from what is stored. A
forecast saved after midnight never counts, so an evening outlook that was not published
in the system leaves its day without a score for good. A missing reading can still be
added and approved later. Method 2 uses its own table. The nightly job can
recompute older scores from the original forecasts and readings. The old worker
and API keep using the method 1 table through rollout and rollback.

Not confirmed: the 0.2 mm limit against the text of WMO-No. 100.
Results are station results for a national forecast, not national accuracy. A single
day belongs to one issue: outside the staff page use whole months of at least 20 days.

Sources: [WMO/TD-No. 1023](https://old.wmo.int/extranet/pages/prog/amp/pwsp/pdf/TD-1023.pdf),
[ECMWF, Nurmi 2003](https://www.ecmwf.int/sites/default/files/elibrary/2003/11401-recommendations-verification-local-weather-forecasts.pdf),
[WMO joint working group](https://jwgfvr.github.io/forecastverification/).

**Weather models (switched off).** Only the maximum is compared. A model gives one minimum
from midnight to midnight, which can be that of another night. Comparing it needs the
model's hourly values, and the lowest of 18:00 to 07:00 from them. That is not built yet.

These four rules (the 08:00 report, 20:00 for Tonight, the maximum of persistence and the
minimum of the models) were confirmed on 29 December 2026.

TAFs are scored separately, against METAR and SPECI: [TAF verification](taf-verification.md).

The [quality framework](quality-verification-framework.md) remains a draft of
operational goals, not implemented automation or a statement of WMO-mandated
targets. [GMS authored products](gms-products.md) is the active schedule reference.
