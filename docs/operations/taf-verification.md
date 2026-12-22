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

## Where it is

| What | Where |
| --- | --- |
| Scoring, no database or network | `apps/api/fastapi/src/forecast_verification/taf/` |
| Read route | `GET /forecast-verification/org/tafs` (`gaa-admin.forecast-verification.read`) |
| Scoring of text files | `apps/api/fastapi/scripts/verify_tafs.py` |
| TAFs | `aviationmet/verification_source.py`: original TAFs of the caller's organisation |
| Reports | `aviation_reports/verification_source.py`: METAR and SPECI of the aerodrome |

The route takes `aerodrome` (default TGPY), `start` and `end` (UTC days on which validity
began; the last 30 that are over by default, at most 92), `start_hour` (0, 6, 12 or 18)
and `include_groups` (off leaves out TEMPO and PROB). Results are computed on request and
not stored. They name no forecaster, by design. An account may ask 10 times a minute, and
each API process works out one score at a time; a request that waits 15 seconds for its turn
gets a 503 with `Retry-After`. A period with more than 1000 TAFs, or with 20,000 METARs or
20,000 SPECIs, is refused, never cut short. A score of one day and one start hour is the
score of a single TAF, which a roster could link to a forecaster: decide who may see that
before a screen is built.

For reports kept outside the platform, save the TAFs and the METARs of a month as two text
files outside the repository, then from `apps/api/fastapi`:

```bash
uv run --frozen --package fast-back python scripts/verify_tafs.py --tafs /home/<you>/private/taf.txt --metars /home/<you>/private/metar.txt --month 2026-11
```

## Method

Forecast and observation are compared every five minutes. A report holds until the next,
for at most 65 minutes. Across a longer gap each side covers at most 90 minutes; the rest
is unobserved and not scored. Every hour of weather counts once for each TAF that covers it,
overall and by hours after validity began: 0-3, 3-6, 6-12, 12-18, 18-24 and 24-30.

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
  below 3 miles, or from 3 to 5 miles without rain. Weather in the vicinity does not count,
  and a TEMPO or PROB group that names only that (VCSH, VCTS) says nothing about the weather.

**Which TAFs.** Original TAFs only. An amendment is not scored and does not remove the
original. A TAF issued late is scored from its time of issue. Of several for one period,
the newest issued before it began counts. BECMG takes effect at the end of its period.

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
- Not reproduced: the 2007 results for Grenada. The TAFs and METARs behind them are lost.

## Limits

A short sample says little: read a month or more, and look at the hours observed beside
every rate. A high share of right hours mostly reflects fair weather, so judge low cloud,
poor visibility and rain by POD, FAR and CSI. The scores describe the TAFs of one
aerodrome, not public forecasts ([forecast quality](forecast-quality.md)). They are not
the ICAO Annex 3 accuracy figures, which use other limits.

## Sources

*Aviation Verify* user manual (NWS) and *TAF Verification Program* (CIMH), with the
workbook `CMOTafV` (2007). The files are not in this repository.
