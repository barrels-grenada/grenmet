# eRegister route audiences

**Status:** Active reference  
**Owner:** Barrels platform  
**Last updated:** 2026-12-30

**Audited 30 December 2026** against the eRegister routers and their dependencies.
Of 42 operations, 24 lack a zone immediately after `/api/v1/eregister`.
The [route catalogue](routes.md#eregister) finds zone words anywhere in the path.
This audit uses [ADR-0025](../adr/0025-api-conventions.md) and the caller each
handler admits. It changes no paths or permissions.

## How to read the inventory

- **Keep** the three anonymous `public` reads and the device-authenticated upload.
- **Migrate** the 23 unzoned staff operations to `admin` in later slices.
  A named permission qualifies for `admin` even when ordinary staff hold it.
  In `src/eregister/router.py`, **Register access** means `BrowserUser` with
  any of `eregister.observe`, `eregister.qc` or `eregister.send`. Other staff
  rows name the specific key checked instead. SYNOP validation also checks
  register access even though it uses `PublicRegisterSession`.
- **Review** thirteen `org` paths. Their intended audience under the current
  checks is `admin`. The `key_holder` dependencies in `src/eregister/dependencies.py`
  check a staff permission without resolving `OrgContext`. Confirm the path
  with consumers before migration. Requiring an organisation would change access.
- **Review** the GMS Pro read separately. `src/eregister/gmspro_router.py` uses
  `GmsProReader` from `src/gmspro/access.py`. With `X-Barrels-Organisation` it
  admits members of an organisation entitled to `gmsdash` (`org`). Without the
  header it admits staff with `gmsdash.guidance.view` (`admin`). Preserve access
  for both groups when choosing a canonical path.

No operation serves only the caller's own records (`me`).

## Operations

| Operation ID | Method | Current path | Audience | Access | Disposition |
| --- | --- | --- | --- | --- | --- |
| `eregisterPublicClimateIndices` | GET | `/api/v1/eregister/public/climate-indices` | public | Anonymous | Keep |
| `eregisterPublicCurrentConditions` | GET | `/api/v1/eregister/public/current` | public | Anonymous | Keep |
| `eregisterPublicMonthSummary` | GET | `/api/v1/eregister/public/month-summary` | public | Anonymous | Keep |
| `eregisterUploadStationReadings` | POST | `/api/v1/eregister/public/station-readings/{binding_id}` | public | Paired device for this station | Keep |
| `eregisterGmsProLatestMetar` | GET | `/api/v1/eregister/gmspro/metar/latest` | org or admin | `GmsProReader` | Review |
| `eregisterGetMissingHours` | GET | `/api/v1/eregister/org/missing-hours` | admin | `eregister.missing_hours.read` | Review |
| `eregisterRecoverMissingHour` | POST | `/api/v1/eregister/org/missing-hours/recover` | admin | `eregister.missing_hours.recover` | Review |
| `eregisterListOldHours` | GET | `/api/v1/eregister/org/old-hours` | admin | Register access | Review |
| `eregisterEnterOldHour` | POST | `/api/v1/eregister/org/old-hours` | admin | Register access | Review |
| `eregisterApproveOldHours` | POST | `/api/v1/eregister/org/old-hours/approve` | admin | `eregister.observations.accept` | Review |
| `eregisterCorrectOldHour` | POST | `/api/v1/eregister/org/old-hours/corrections` | admin | `eregister.observations.correct` | Review |
| `eregisterLoadOldSheet` | POST | `/api/v1/eregister/org/old-hours/sheet` | admin | Register access | Review |
| `eregisterCheckOldSheet` | POST | `/api/v1/eregister/org/old-hours/sheet/check` | admin | Register access | Review |
| `eregisterRefuseOldHour` | POST | `/api/v1/eregister/org/old-hours/{old_hour_id}/refuse` | admin | `eregister.observations.reject` | Review |
| `eregisterTakeBackOldHour` | POST | `/api/v1/eregister/org/old-hours/{old_hour_id}/take-back` | admin | Register access; own hours only | Review |
| `eregisterListQcFlags` | GET | `/api/v1/eregister/org/qc-flags` | admin | `eregister.qc_limits.read` | Review |
| `eregisterListQcLimits` | GET | `/api/v1/eregister/org/qc-limits` | admin | `eregister.qc_limits.read` | Review |
| `eregisterPutQcLimits` | PUT | `/api/v1/eregister/org/qc-limits/{element}` | admin | `eregister.qc_limits.set` | Review |
| `eregisterGetQmsMetrics` | GET | `/api/v1/eregister/org/qms-metrics` | admin | `eregister.qms.read` | Review |
| `eregisterListRegisterObservations` | GET | `/api/v1/eregister/observations` | admin | Register access | Migrate |
| `eregisterCreateRegisterObservation` | POST | `/api/v1/eregister/observations` | admin | Register access | Migrate |
| `eregisterReviewRegisterDay` | POST | `/api/v1/eregister/observations/review-day` | admin | `eregister.days.review` | Migrate |
| `eregisterValidateSynopObservation` | POST | `/api/v1/eregister/observations/validate-synop` | admin | Register access | Migrate |
| `eregisterAcceptRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/accept` | admin | `eregister.observations.accept` | Migrate |
| `eregisterOverrideRegisterObservationBufr` | POST | `/api/v1/eregister/observations/{observation_id}/bufr-override` | admin | `eregister.bufr.override` | Migrate |
| `eregisterCorrectRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/correct` | admin | `eregister.observations.correct` | Migrate |
| `eregisterEmailRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/email` | admin | `eregister.observations.email` | Migrate |
| `eregisterPublishRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/publish` | admin | `eregister.observations.publish` | Migrate |
| `eregisterRejectRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/reject` | admin | `eregister.observations.reject` | Migrate |
| `eregisterReopenRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/reopen` | admin | `eregister.observations.reopen` | Migrate |
| `eregisterReviewRegisterObservation` | POST | `/api/v1/eregister/observations/{observation_id}/review` | admin | `eregister.observations.review` | Migrate |
| `eregisterListObservationSends` | GET | `/api/v1/eregister/observations/{observation_id}/sends` | admin | Register access | Migrate |
| `eregisterListRegistryStations` | GET | `/api/v1/eregister/stations` | admin | Register access | Migrate |
| `eregisterAddStation` | POST | `/api/v1/eregister/stations` | admin | `eregister.stations.manage` | Migrate |
| `eregisterGetRegistryStation` | GET | `/api/v1/eregister/stations/{station_id}` | admin | Register access | Migrate |
| `eregisterEditStation` | PATCH | `/api/v1/eregister/stations/{station_id}` | admin | `eregister.stations.manage` | Migrate |
| `eregisterPutStationSending` | PUT | `/api/v1/eregister/stations/{station_id}/sending` | admin | `eregister.stations.sending` | Migrate |
| `eregisterGetStationSettings` | GET | `/api/v1/eregister/stations/{station_id}/settings` | admin | Register access | Migrate |
| `eregisterPutStationSettings` | PUT | `/api/v1/eregister/stations/{station_id}/settings` | admin | `eregister.stations.manage` | Migrate |
| `eregisterSeasonSummary` | GET | `/api/v1/eregister/org/season-summary` | org | Climate Bulletin author and `wxproducts.products.draft` | Keep |
| `eregisterListAwcCrosscheck` | GET | `/api/v1/eregister/awc-crosscheck` | admin | Register access | Migrate |
| `eregisterExportRegisterObservations` | GET | `/api/v1/eregister/export` | admin | `eregister.observations.export` | Migrate |
| `eregisterGetWmoDeliveries` | GET | `/api/v1/eregister/wmo-deliveries` | admin | Register access | Migrate |

## Updating the inventory

Add each new operation to the table with its zone immediately after `eregister`.
For a migration, keep the old path as a deprecated alias while developers
regenerate the client and move consumers over. When the alias leaves OpenAPI,
remove its row and any matching exception in `tests/test_eregister_route_zones.py`.
The 11 historical public CAP feed operations under `/api/cap/` keep their URLs.
