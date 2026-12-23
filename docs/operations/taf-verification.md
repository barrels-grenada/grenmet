# TAF verification

**Status:** Built, not yet used operationally; no screen yet
**Owner:** GMS (method and use of the results); maintained by Barrels Grenada
**Last updated:** 2026-12-22
**Issue:** #4102

Scores the TAFs GMS issued against the METARs and SPECIs that followed. It rebuilds the
TAF verification program that the Caribbean Institute for Meteorology and Hydrology
(CIMH) introduced in 2007 as an Excel workbook, itself an adaptation of *Aviation Verify*
of the United States National Weather Service (NWS). Nothing has to be collected or typed
in: the TAFs come from the TAF desk and the reports from the weather database.

This is the check after the event: was the TAF right? The check before it, whether the TAF
is written correctly, is the coding rules on the TAF desk
([WMO conformance](eregister-wmo-conformance.md)).

## Where it is

| What | Where |
| --- | --- |
| Scoring, no database or network | `apps/api/fastapi/src/forecast_verification/taf/` |
| Read route | `GET /forecast-verification/org/tafs` (`gaa-admin.forecast-verification.read`) |
| Scoring of text files | `apps/api/fastapi/scripts/verify_tafs.py` |
| TAFs | `aviationmet/verification_source.py`: original TAFs of the caller's organisation |
| Reports | `aviation_reports/verification_source.py`: METAR and SPECI of the aerodrome |

The route takes `aerodrome` (default TGPY), `start` and `end` (the first and last UTC day of
one calendar month in which validity began), `start_hour` (0, 6, 12 or 18) and
`include_groups` (off leaves out TEMPO and PROB). Results are computed on request and not
stored. They name no forecaster, by design. More than 1000 TAFs, 20,000 METARs or 20,000
SPECIs are refused, never cut short.

**By the month.** The scores describe the forecasts of a month, never a single TAF or its
forecaster. The route gives one whole calendar month, once its last TAF has ended: the
scores of December are there from 06 UTC on 2 January. A month needs at least 10 TAFs that a
report can be held against, one start hour needs as many of every start hour that was used,
and an element with fewer than 10 TAFs behind it has no result (0 hours, no rates). The least
of 10 holds for each element, start hour and choice of groups. A TEMPO or PROB group counts only
for an element that a report of its hours gives. The comparison with the last report has no
result while 1 to 9 TAFs of the month had no such report: the difference would be theirs. The gust
speed, and what became of the hours in which a TEMPO was justified or the weather of a PROB was
seen, need 10 TAFs of their own.
Anything else is refused (422). The owner decides whether anyone may see more than that,
before a screen shows it.

**One at a time.** An account may ask 10 times a minute and may have one score running or
waiting; another one gets a 429. Each API process works out one score at a time, and a
request that waits 15 seconds for its turn gets a 503. Both answers carry `Retry-After`.

For reports kept outside the platform, save the TAFs and the METARs of a month as two text
files outside the repository, then from `apps/api/fastapi`:

```bash
uv run --frozen --package fast-back python scripts/verify_tafs.py --tafs /home/<you>/private/taf.txt --metars /home/<you>/private/metar.txt --month 2026-11
```

The script also counts what the coding rules say about those TAFs, and names every TAF it
could not read, with the reason, and every message whose header is damaged. The coding rules read
the text of the file as it stands: a source that leaves out the `=` or writes small letters gives a
finding for each TAF.

## Method

Forecast and observation are compared every five minutes. A report holds until the next,
for at most 65 minutes. Across a longer gap each side covers at most 90 minutes; the rest
is unobserved and not scored. Every hour of weather counts once for each TAF that covers it,
overall and by hours after validity began: 0-3, 3-6, 6-12, 12-18, 18-24 and 24-30.

A report that says nothing (NIL, slashes only, not readable, or stored without its text) ends
the one before it, and its time is unobserved. Of a report and its corrections (COR, CCA, CCB)
the last one says what was observed. No weather in a report means dry only when its visibility or its cloud was
measured. An FM group replaces everything written before it
([MET.TR.220](https://www.legislation.gov.uk/eur/2017/373/annex/V/division/SPECIFIC/adopted)): a
BECMG that is not complete by then never is, and a TEMPO or PROB group ends there.

| Category | Ceiling | Visibility |
| --- | --- | --- |
| 1 | below 200 ft | below half a statute mile |
| 2 | 200 to 400 ft | half to below 1 mile |
| 3 | 500 to 900 ft | 1 to below 2 miles |
| 4 | 1000 to 1900 ft | 2 to below 3 miles |
| 5 | 2000 to 3000 ft | 3 to 5 miles |
| 6 | 3100 to 6500 ft | above 5 miles |
| 7 | 6600 to 12000 ft | |
| 8 | higher, or no ceiling | |

- **Flight category:** the worse of the two. LIFR: ceiling or visibility 1 or 2. IFR:
  ceiling 3, or visibility 3 or 4. MVFR: ceiling 4 or 5, or visibility 5. VFR: better.
- **POD** is hits over observed, **FAR** is false alarms over forecast and **CSI** is hits
  over observed or forecast. A **bust** is two or more categories out, except between two
  ceilings above 3000 ft.
- **Wind direction** is right within 30 degrees, scored when more than 5 kt was observed
  and neither wind is variable. **Speed** is right when less than 8 kt out. **Light wind**
  is 5 kt or less forecast and 6 kt or less observed.
- **Gusts** count from 16 kt; the speed is right when less than 10 kt out.
- **Weather:** rain or showers, thunderstorms, and fog, mist or haze. The last counts only
  below 3 miles, or from 3 to 5 miles without rain. Weather in the vicinity does not count.
  Weather that the coding rules forbid (MIRA, VCRA) is unknown weather, in a TAF and in a
  report: while it holds, everything but the weather is scored.
- **Weather that is not scored in a TEMPO or PROB group (provisional until GMS agrees):** a
  group that names only such weather, for example VCSH, VCTS, DZ, SQ or FC, says nothing
  about the weather. The prevailing rain goes on. Named beside rain (`VCSH -SHRA`), the
  group says rain. BECMG and FM are different: they replace the weather, so `BECMG VCSH`
  ends the rain. For ICAO accuracy, DZ is precipitation and does count.

**Which TAFs.** Original TAFs only. An amendment is not scored, and an original that was
amended or cancelled is still scored over its whole validity. A TAF issued late is scored
from its time of issue. Of several for one period, the newest issued before it began
counts. BECMG takes effect at the end of its period.

**TEMPO.** A TEMPO group is justified while the element changed category at least twice
within three hours, widened by half that stretch on each side. While it is justified, the
closer of the TEMPO and the prevailing forecast counts. While it is not, the worse counts.
When both miss by one category, one above and one below, the workbook's choice is used; the
manual is silent. A TEMPO wind without gusts, or weather that leaves out part of the
prevailing weather, says that part stops for a time.

| Result | Meaning |
| --- | --- |
| Hit, improved | Justified, and TEMPO was right, or closer than the prevailing forecast |
| Should be prevailing | Steady conditions, and TEMPO was the closer one |
| Benign | Not needed, and it promised better conditions |
| Hurt | Not needed, and it promised worse conditions |

Justified, should be prevailing, benign and hurt add up to all TEMPO hours.

**PROB.** The worse forecast always counts. The verified rate of a PROB30 or PROB40 group
should be near 0.3 to 0.4. PROB30 TEMPO and PROB40 TEMPO are scored as PROB.

## Rain that matters

Most rain in the reports of a tropical aerodrome is light, and a TAF does not have to
mention light rain. The score of all rain is therefore low by nature. `moderate_rain`
counts by the same rules with light rain, forecast or observed, read as no rain. Both are
shown: the first says how often it rained unannounced, the second whether the rain that
limits an aircraft was forecast.

## ICAO accuracy

`icao_accuracy` holds the TAF against the *operationally desirable accuracy* of ICAO
Annex 3, Attachment B: a range for each element, and the share of cases that should fall
inside it. It is guidance, not a limit a TAF must meet.

| Element | In range | Share asked |
| --- | --- | --- |
| Wind direction | within 20 degrees | 80% |
| Wind speed | within 5 kt | 80% |
| Visibility | within 200 m up to 800 m, within 30% above | 80% |
| Precipitation | occurs in both, or in neither | 80% |
| Cloud amount | below 1500 ft within one category; above, BKN or OVC in both or in neither | 70% |
| Cloud height | within 100 ft up to 1000 ft, within 30% above | 70% |

ICAO does not say how to count. The counting follows the Hong Kong Observatory, which
publishes its method and yearly results, so the figures can be set beside each other:

- The share is time in range over time verified. Ranges are measured from the forecast
  value, and 30% of a visibility is widened to the next value that can be written.
- Precipitation is moderate or heavy, or a thunderstorm. Light rain is not counted.
- Cloud amount is not counted from 5000 ft up. Cloud height is verified only while BKN or OVC
  is both forecast and observed and at least one of the two is below 5000 ft: often few
  hours, so look at `hours` first.
- A TEMPO or PROB group earns at most half of its period, because a temporary change fills
  less than that. One that never comes true costs a third of its period. The period is the
  whole time of the group that reports cover, also for an element that is verified for only
  part of it, such as the cloud height. A BECMG group is treated the same way until its
  change is complete.

It differs from Hong Kong in these points: ICAO's own wind limits are kept, where Hong Kong
allows a TAF 60 degrees and 10 kt; time is counted in steps of five minutes, not one; the
direction is verified when more than 5 kt was observed and neither wind is variable; and of
two groups that name an element at once, only the one that began first counts, and of one
start the one written first.

## Better than the last report?

`skill` compares the TAF with *persistence*: the last complete report sent before the TAF was
issued, at most three hours old by its own time, kept as the forecast for the whole period.
A correction sent after the issue is used for what was observed, not for what was known.
Both are scored by the same categories and only over the time in which both can be verified:
where the TAF gives no visibility, the last report is not counted either. A skill of 1 is a perfect TAF, 0 is no better
than the last report, and below 0 is worse. In settled weather persistence is nearly always
right, and one needless TEMPO makes the skill strongly negative: read it over months that
had weather.

## Where the 2007 workbook and its manual disagree

The manual is followed. The workbook's macros do something else in these places, so results
are not comparable one to one with old workbook results:

| Point | Manual, and here | Macros |
| --- | --- | --- |
| Time for two changes to justify a TEMPO | 3 hours | 2 hours |
| Wind speed and gusts | Knots, less than 8 and less than 10 | Steps of 4 and 5 knots |
| PROB verified while its weather was observed | The weather the group names | Weather codes mixed up |
| TEMPO without the prevailing gusts, or without some of the prevailing weather | Scored | Skipped, except for NSW |

The last row follows from the manual's rule that each element is judged with the better of
the two forecasts; the manual does not spell the case out.

GMS should confirm the three-hour rule: it decides how often a TEMPO is called justified.
It is one constant, `VARIABILITY_WINDOW` in `timeline.py`.

Left out: the comparison with model guidance (MOS, not produced for Grenada), snow and
freezing weather as elements of their own (freezing rain counts as rain), drizzle, and
results by forecaster.

## How it was checked

- The manual's worked examples for TEMPO and PROB are tests.
- The macros' rules for ceiling, visibility, flight category and TEMPO, rewritten
  separately, gave the same counts in 3000 random cases once both used three hours. This
  was a rewrite, not the workbook itself, and it did not cover wind, gusts or PROB.
- Flight categories match the Aviation Weather Center's own decode on every recorded TGPY
  METAR in the test corpus (December 2026).
- The worked example of the Hong Kong Observatory's note (a TAF with a TEMPO, a BECMG and an
  FM group, 1500 of 1800 minutes in range) is a test.
- The ICAO accuracy of the prevailing forecasts of one real month, worked out by a second
  program that shares no code with this one, agreed within 0.1 percentage point for wind
  direction, wind speed, visibility, precipitation and cloud amount. That month had no hour
  to compare for cloud height, and the rule for temporary groups was not part of it.
- Not reproduced: the 2007 results for Grenada. The TAFs and METARs behind them are lost.

## Limits

A short sample says little: read a month or more, and look at the hours observed beside
every rate. A high share of right hours mostly reflects fair weather, so judge low cloud,
poor visibility and rain by POD, FAR and CSI. The scores describe the TAFs of one
aerodrome, not public forecasts ([forecast quality](forecast-quality.md)). The categories
of the 2007 program and ICAO's ranges are different questions: only `icao_accuracy` may be
quoted as the ICAO figures.

The message forms of the United States are not read: a TAF with `P6SM` or `SKC` counts as
unreadable, and a visibility in statute miles in a report is an unknown visibility.

## Sources

*Aviation Verify* user manual (NWS) and *TAF Verification Program* (CIMH), with the
workbook `CMOTafV` (2007). The files are not in this repository.

ICAO accuracy: Hong Kong Observatory,
[Technical Note 105](https://www.hko.gov.hk/en/publica/tn/files/tn105a.pdf), with ICAO's
table, the method and the results of 2011 to 2020.
