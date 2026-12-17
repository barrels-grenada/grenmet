# Automatic-station CSV against the wis2box templates (#1313)

**Status:** Working note  
**Owner:** GMS (operational content); maintained by Barrels Grenada  
**Last updated:** 2026-12-17

Item 7 of [ADR-0056](../adr/0056-reuse-from-wmo-raf-open-source.md). Pinned by
`scripts/sutron-collector/tests/test_wis2_template_mapping.py`.

## What was checked

- **Our CSV:** the Sutron collector writes SURFACE's native CSV (`surface_export.py`: `datetime;` plus SURFACE variable symbols).
- **What wis2box reads:** SURFACE's publisher builds the hourly wis2box CSV for the vendored template `Surface-RA-IV-100` (`scripts/wis2-setup/`; v1, modified 2026-05-20). Our own eRegister CSV already pins the same header (`test_wis2_columns_match_the_vendored_template`).
- **Not compared:** the "AWS template" in `wmo-raf/adl` `core/dispatchers/csv2bufr_templates.py`. It could not be fetched from this environment (no outside network), so no column of it is claimed here. The station make is also still unconfirmed by the Met office (the collector's logger tags are Sutron). Redo the comparison column by column when the file is available.

## Column, unit and gap table

| Sutron tag | SURFACE symbol | wis2box column | Our unit | Template unit | Status |
| --- | --- | --- | --- | --- | --- |
| AT, ATMIN, ATMAX | TEMP, TEMPMIN, TEMPMAX | `air_`, `minimum_air_`, `maximum_air_temperature` | degC | K | SURFACE must add 273.15 |
| DP | TDEWPNT | `dewpoint_temperature` | degC | K | same |
| RH | RH | `relative_humidity` | % | % | match |
| BARO | PRESSTN | `station_pressure` | hPa | Pa | SURFACE must multiply by 100 |
| QNH | PRESSEA | `msl_pressure` | hPa | Pa | same; QNH is not QFF, see below |
| WSA, WDA | WNDSPAVG, WNDDAVG | `wind_speed`, `wind_direction` | m/s, deg | m/s, deg | match; template period is 10 min |
| GUST | WNDSPMAX | `maximum_wind_gust_speed_10_minutes` | m/s | m/s | match |
| RAIN | PRECIP | `total_precipitation_1_hour` | mm | kg m-2 | 1:1; the logger value must be the hourly total |

## Mismatches and decisions

1. **Unit conversions are SURFACE's job.** Nothing here converts degC to K or hPa to Pa; the dry-run upload (`dryrun-upload.sh`, `check_bufr.py`) is the check. Reason: ADR-0010 adds no bridge code.
2. **Precipitation windows.** The vendored template has 1 h, 6 h and 24 h totals (plus a period-duration column); the issue lists 1, 3, 6, 12 and 24 h from the AWS template. We send 1 h only. Fix when the AWS template is confirmed: derive 3 h and 12 h in SURFACE only if the template needs them.
3. **Gust windows.** Template: 10 min and 1 h. We send the 10 min gust only (`GUST`); no 1 h gust is collected.
4. **Not published, by design:** `WSI`, `WDI` (instantaneous wind), `GUSTDIR`, `QFE`, `QFF`, `BATTERY` have no template column. QNH is mapped to `msl_pressure` because it is the only sea-level value the template takes; whether the Met office wants QFF there instead is a question for them.
5. **Time:** the CSV carries poll time, not logger measurement time; off-hour polls must not be published as top-of-hour (see the collector README).
