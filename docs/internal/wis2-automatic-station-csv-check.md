# Automatic-station CSV against the wis2box templates (#1313)

**Status:** Checked against the WMO AWS template (v7) and the `wmo-raf/adl` copy of it  
**Owner:** GMS (operational content); maintained by Barrels Grenada  
**Last updated:** 2026-12-18

Item 7 of [ADR-0056](../adr/0056-reuse-from-wmo-raf-open-source.md). Pinned by
`scripts/sutron-collector/tests/test_wis2_template_mapping.py`.

## Station and path

The automatic station at WIGOS `0-20000-0-78958` is a Sutron logger (confirmed by the owner,
18 Dec 2026). Its data reaches the office collector over a Digi XTend 900 MHz radio modem
(`scripts/sutron-collector/README.md`). The collector writes SURFACE's native CSV
(`surface_export.py`: `datetime;` plus SURFACE variable symbols), SURFACE ingests it, and
SURFACE's built-in publisher writes the hourly wis2box CSV (ADR-0010). No code of ours builds
the wis2box CSV.

## What was compared

| Source | Version and licence | Used for |
| --- | --- | --- |
| WMO `csv2bufr-templates` `templates/aws-template.json` | v7, "AWS (GBON minimal)", modified 2026-12-10; Apache-2.0 | The official AWS template: 44 data columns, BUFR sequence 3 07 096 |
| `wmo-raf/adl` `adl/src/adl/core/dispatchers/csv2bufr_templates.py` | main at `c24e436`; MIT | ADL's description of the same AWS template: column, type, unit, window |
| Vendored `scripts/wis2-setup/Surface-RA-IV-100.json` | v1, modified 2026-05-20 | The template the wis2box actually runs for our station (sequence 3 07 084); 77 distinct data columns |
| SURFACE publisher header (`scripts/wis2-setup/test-data/`, synthetic row) | generated from SURFACE's column order | What SURFACE emits: 86 columns |

Results of the comparison:

- The ADL AWS template and the official WMO AWS v7 template have the same 44 data columns (the order differs; ADL groups them by quantity). No column is missing on either side.
- The vendored `Surface-RA-IV-100` template reads 38 of those 44 columns. The six it does not read are `method_of_ground_state_measurement`, `method_of_snow_depth_measurement`, `maximum_wind_gust_direction_3_hours`, `maximum_wind_gust_speed_3_hours`, `total_precipitation_3_hours` and `total_precipitation_12_hours`. It adds 39 others (cloud, weather, soil, min and max temperature, 24 h pressure change and so on). Unlike the upstream copy, ours reads `update_sequence_number` from the CSV (a local change for corrections; upstream sets it to 0).
- SURFACE's publisher header carries all 44 AWS columns, including those six, so the wis2box reads by name and ignores the six. Nothing needs to change in our collector for the AWS template to be satisfied; the six stay empty.
- Units follow the template's `valid_min`/`valid_max` ranges (K, Pa, m/s, degree, kg m-2) and ADL's unit field; both agree. One ADL detail does not match the range: `precipitation_intensity` is `kg/m^2/h` in ADL while the BUFR range (0 to 0.65534) reads as kg m-2 s-1. We send no intensity, so nothing here depends on it.

## Column by column: the 44 AWS columns

"Ours" is what the Sutron to SURFACE path supplies today. "Station" columns are SURFACE station metadata (set once in SURFACE, not read from the logger). A blank "Ours" means no source.

| AWS column | Type, template unit | Ours | Our unit | Vendored template | Status |
| --- | --- | --- | --- | --- | --- |
| `wsi_series`, `wsi_issuer`, `wsi_issue_number`, `wsi_local` | int, int, int, string | Station: `0-20000-0-78958` | n/a | read | match (range check pins series 0) |
| `wmo_block_number`, `wmo_station_number` | int | Station: 78, 958 | n/a | read | match |
| `station_type` | int, code 0 to 3 | Station | n/a | read | match; 0 = automatic |
| `year`, `month`, `day`, `hour`, `minute` | int | SURFACE observation time | UTC | read | match, but see mismatch 5: our CSV time is the poll time |
| `latitude`, `longitude` | decimal, degree | Station | degree | read | match |
| `station_height_above_msl`, `barometer_height_above_msl` | decimal, m | Station | m | read | match; the heights must come from the survey, not be guessed |
| `station_pressure` | decimal, Pa | `BARO` to `PRESSTN` | hPa | read | SURFACE multiplies by 100 |
| `msl_pressure` | decimal, Pa | `QNH` to `PRESSEA` | hPa | read | same; QNH is not QFF (mismatch 4) |
| `geopotential_height` | int, m | none | n/a | read | not collected; only for standard-level reports, left empty |
| `thermometer_height` | decimal, m | Station | m | read | match |
| `air_temperature` | decimal, K | `AT` to `TEMP` | degC | read | SURFACE adds 273.15 |
| `dewpoint_temperature` | decimal, K | `DP` to `TDEWPNT` | degC | read | same |
| `relative_humidity` | int, % | `RH` to `RH` | % | read | match (template wants an integer; SURFACE rounds) |
| `method_of_ground_state_measurement`, `ground_state` | int, code | none | n/a | `ground_state` read; method not read | not applicable at this station |
| `method_of_snow_depth_measurement`, `snow_depth` | int, decimal m | none | n/a | `snow_depth` read; method not read | not applicable (no snow) |
| `precipitation_intensity` | decimal, see above | none | n/a | read | not collected; no mapping needed |
| `anemometer_height` | decimal, m | Station | m | read | match |
| `time_period_of_wind` | int, minute, -10 to 0 | Station value (-10) | minute | read as a column | match only if the logger averages wind over 10 min; confirm with the station settings (open) |
| `wind_direction` | int, degree | `WDA` to `WNDDAVG` | degree | read | match |
| `wind_speed` | decimal, m/s | `WSA` to `WNDSPAVG` | m/s | read | match |
| `maximum_wind_gust_speed_10_minutes` | decimal, m/s | `GUST` to `WNDSPMAX` | m/s | read | match; template window is the last 10 min |
| `maximum_wind_gust_direction_10_minutes` | int, degree | `GUSTDIR` to `WNDGUSTD` | degree | read | collected in SURFACE, but SURFACE's publisher does not take our new variable: mismatch 3 |
| `maximum_wind_gust_direction_1_hour`, `maximum_wind_gust_speed_1_hour` | int degree, decimal m/s | none | n/a | read | not collected (mismatch 3) |
| `maximum_wind_gust_direction_3_hours`, `maximum_wind_gust_speed_3_hours` | int degree, decimal m/s | none | n/a | not read | not collected, not read by wis2box (mismatch 3) |
| `rain_sensor_height` | decimal, m | Station | m | read | match |
| `total_precipitation_1_hour` | decimal, kg m-2 | `RAIN` to `PRECIP` | mm | read | 1 mm = 1 kg m-2; the logger value must be the hourly total (mismatch 2) |
| `total_precipitation_3_hours`, `total_precipitation_12_hours` | decimal, kg m-2 | none | n/a | not read | not collected, not read by wis2box (mismatch 2) |
| `total_precipitation_6_hours`, `total_precipitation_24_hours` | decimal, kg m-2 | none | n/a | read | derived by SURFACE if at all; empty otherwise (mismatch 2) |

Sutron tags that are not in the AWS template at all: `ATMIN`, `ATMAX` (SURFACE maps them to `minimum_air_temperature` and `maximum_air_temperature`, which only the vendored template reads), and `WSI`, `WDI`, `QFE`, `QFF`, `BATTERY` (no column in either template).

## Mismatches and decisions

1. **Unit conversions are SURFACE's job.** Nothing here converts degC to K or hPa to Pa; the dry-run upload (`dryrun-upload.sh`, `check_bufr.py`) is the check. Reason: ADR-0010 adds no bridge code. The template's ranges (50000 to 150000 Pa, 193.15 to 333.15 K) reject a value left in hPa or degC, so a missed conversion fails loudly rather than publishing a wrong number.
2. **Precipitation windows.** The AWS template has 1, 3, 6, 12 and 24 h totals; the vendored template reads 1, 6 and 24 h. We collect the 1 h total only. 3 h and 12 h are not read by the vendored template, so no work is needed. Fix only if the Met office moves the dataset to the plain AWS template: derive the 3, 6, 12 and 24 h totals in SURFACE from the hourly values.
3. **Gust windows and direction.** The template takes the 10 min, 1 h and (AWS only) 3 h gust, each with a direction. We send the 10 min gust speed. No 1 h or 3 h gust is collected, and `GUSTDIR` is held in SURFACE as `WNDGUSTD`, a variable we add (`NEW_SURFACE_VARIABLES`) that the publisher does not map to `maximum_wind_gust_direction_10_minutes`. Decision: leave the direction empty (an empty column is encoded as missing, which the template allows); revisit only if the Met office needs gust direction on WIS2.
4. **QNH versus QFF.** `msl_pressure` is the only sea-level value the templates take. We map QNH to it because that is the airport value the logger already computes. Whether the Met office wants QFF there instead is a question for them (open).
5. **Time.** The CSV carries poll time, not logger measurement time; off-hour polls must not be published as top-of-hour (see the collector README). The collector polls every ten minutes, so the hourly row must come from the poll nearest the hour.
6. **Wind averaging period.** `time_period_of_wind` is a column, not a constant, in both templates (range -10 to 0 minutes). SURFACE writes the station's configured value. It must match the logger's real averaging period; this repository cannot check it (open, station settings).
7. **Not published, by design:** `WSI`, `WDI` (instantaneous wind), `QFE`, `QFF` and `BATTERY` have no template column.
8. **Template version.** The vendored `Surface-RA-IV-100` v1 reads `update_sequence_number` from the CSV; the official AWS v7 does not carry the field in its data list. If we ever switch to the AWS template, re-pin to v7 (its change log: v6 fixed `anemometer_height` mapping to the wrong sensor height) and rerun `check_bufr.py`.

## Result

No column of the AWS template is missing or wrong for the values the Sutron station supplies today. What stays open is station-side: the wind averaging period (6), the QNH or QFF choice (4) and whether gust direction is wanted (3). None blocks publishing.
