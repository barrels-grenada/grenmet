# ICAO / WMO Compliance Traceability Matrix

**Status:** Draft  
**Owner:** GMS (operational content); maintained by Barrels Grenada  
**Last updated:** 2026-12-16 (status checked against origin/dev, `src/aviationmet`, `src/eregister`, `src/wxproducts`, `src/cap`)

| Field | Detail |
|---|---|
| **Version** | 1.0 |
| **Status** | Draft |
| **Owner** | Digital Transformation Officer |
| **Aviation lead** | Aviation MET lead |
| **Last reviewed** | June 2026 |

> This matrix maps international obligations and standards to GMS digital features. It ensures every significant digital capability can be traced to a real requirement, and every significant obligation has an identified owner and a digital response. It is a living document — update it when standards change or implementation status changes.

---

## How to read this matrix

| Column | Meaning |
|---|---|
| **Standard / Mandate** | The international standard, annex, or document |
| **Requirement** | What the standard requires |
| **GMS implication** | What that requirement means for Grenada Meteorological Service specifically |
| **Digital feature** | The system capability that addresses it |
| **Owner** | Who is responsible for this area at GMS |
| **Status** | Current implementation status |
| **Evidence** | How compliance will be demonstrated |

**Status values:** `Implemented` · `Partial` · `Planned` · `Gap` · `Not applicable`

---

## Section A — ICAO Aviation Meteorological Services

### Source: ICAO Annex 3 — Meteorological Service for International Air Navigation

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Provision of meteorological service to international air navigation | GMS is the designated meteorological authority for MBIA and Grenada airspace | Aviation MET module; METAR/SPECI/TAF production workflow | Aviation MET lead | Partial | SOP, product archive |
| Routine aerodrome observations (METAR) | Issue METAR at scheduled intervals | METAR composition, validation, transmission, and archive | Aviation MET lead | Partial | Archive records, timestamp logs |
| Special observations (SPECI) | Issue SPECI when defined thresholds are met | SPECI trigger rules, composition, and archive | Aviation MET lead | Partial | SPECI archive, threshold documentation |
| Aerodrome forecasts (TAF) | Issue TAF for MBIA at scheduled intervals; amend when conditions change | TAF drafting, review, approval, amendment, and archive workflow | Aviation MET lead | Partial | TAF archive, amendment records |
| Aerodrome warnings | Issue aerodrome warnings for hazardous conditions | Aerodrome warning lifecycle in `src/aviationmet`: draft, optional second-person check (organisation setting), issue, amend, cancel, expire; insert-only transmission log; desk at gaa-admin `/wxproducts/warnings`. Thresholds, recipients and real channels not built | Aviation MET lead | Partial | Warning records, transmission log, audit trail |
| Trend forecasts (TREND) | Issue trend forecasts when applicable | Trend forecast module (if operationally required) | Aviation MET lead | Gap | Operational assessment |
| Low-level wind shear alerts | Issue alerts when wind shear is observed or forecast | Wind-shear kind of the same `src/aviationmet` warning lifecycle; LLWS thresholds and recipients not yet given by GMS | Aviation MET lead | Partial | Alert records |
| Pilot briefings | Provide pre-flight meteorological briefings | Briefing record API (`src/aviationmet/service_briefing.py`, #4112); no briefing dashboard or screen | Aviation MET lead | Partial | Briefing log |
| SIGMET coordination | Coordinate SIGMET issuance with VAAC/TCAC as applicable | SIGMET coordination log API (`src/aviationmet/service_briefing.py`, #4112); no coordination procedure or screen | Aviation MET lead | Partial | Coordination log |
| Contingency procedures | Maintain backup procedures if primary system fails | Fallback SOP; offline backup checklist | Aviation MET lead + DTO | Gap | SOP document |
| Records and audit | Maintain records of all aviation products issued | Archive with timestamps, authorship, and amendment history | DTO | Partial | Archive, audit log |

### Source: ICAO Doc 10157 — PANS-MET (Procedures for Air Navigation Services — Meteorology)

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Detailed procedures for METAR/SPECI production | Standard operating procedure for observation and coding | Aviation SOP; METAR composition tool with validation | Aviation MET lead | Gap | SOP document |
| TAF production procedures | Standard procedure for TAF drafting and amendment | TAF workflow; amendment tracking | Aviation MET lead | Gap | SOP document |
| Runway visual range (RVR) procedures | RVR observation and reporting procedures | RVR field in METAR tool; SOP | Aviation MET lead | Gap | SOP, METAR records |
| Meteorological information exchange | Timely transmission of aviation products to ATC, airlines, and AFTN | Dissemination log; transmission records | Aviation MET lead | Gap | Transmission audit |
| Quality management system | QMS for aviation MET services | Audit trail, correction records, performance review | Aviation MET lead + DTO | Gap | QMS records |

### Source: ICAO Doc 9859 — Safety Management Manual (aviation MET context)

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Safety-critical product traceability | Aviation MET products must be traceable to issuing forecaster | Author ID, timestamp, and approval record on each product | DTO | Partial | Audit log |
| Incident reporting | Weather-related aviation incidents should trigger a report | Aviation weather incident report SOP | Aviation MET lead | Gap | Incident log |

---

## Section B — WMO Warning and Alerting Standards

### Source: WMO CAP (Common Alerting Protocol) — ITU-T X.1303 / OASIS CAP 1.2

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Standard format for all-hazard alerts | Public warnings should be machine-readable CAP messages | CAP alert generator; approval before publish (draft → submit → approve → publish → cancel/expire; the author may approve their own alert, while the optional review record must come from another user; audited duty-supervisor emergency publish), per ADR-0023 | Warning lead | Implemented | CAP XML feed, audit trail |
| Multi-channel dissemination | CAP enables consistent message across web, mobile, radio, SMS | CAP feeds; webhook, email and push side effects queued for the ARQ worker (`src/cap/tasks.py`); WIS2 hand-off is built and off by default (queued only when both its settings are set; before it is switched on, the local wis2box must be live and the gap in the order of hand-off closed, ADR-0056); MQTT is not planned | DTO | Partial | Feed endpoints and side-effect job records |
| Alert area definition | Affected area defined as polygon, circle, or geocode | Area fields in CAP schema: polygon, multipolygon, circle, geocode | Warning lead | Implemented | CAP XML output |
| Alert validity and expiry | Effective and expiry times required | `onset`, `expires` fields; worker job `expire_cap_alerts` expires an alert once every info block has ended | Warning lead | Implemented | CAP schema, `src/cap/expiry.py` |
| Update and cancellation messages | Warnings must be formally updated and cancelled | Update/cancel/expire lifecycle | Warning lead | Implemented | Audit trail |

### Source: WMO Manual on the WMO Integrated Global Observing System (WIGOS) / WIGOS Metadata Standard

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Station metadata registration | AWS and manual stations should have WIGOS Station Identifiers (WSI) | Station metadata catalogue with WSI fields | Observations lead | Partial | MBIA sandbox publication uses a WIGOS ID; remaining stations and Carriacou require audit or registration |
| Observation availability reporting | Timely submission of observation data | Automated data pipeline with availability monitoring | Observations lead + DTO | Partial | Pipeline logs |
| Data quality flags | Observations should carry QC flags | QC layer in data ingestion pipeline | Observations lead | Gap | QC records |

### Source: WMO WIS 2.0 — WMO Information System 2.0

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Data discovery via MQTT/HTTP | Publish dataset metadata for discovery by global community | wis2box dataset and WCMP2 metadata publication | DTO | Partial (sandbox) | Synop dataset configured; WCMP2 validation and Global Discovery Catalogue visibility pending |
| Core and recommended data publication | Publish core surface observations and CAP alerts to WIS2 | SURFACE publisher for observations; separate CAP worker path | Observations lead + DTO | Partial | Sandbox observation publication verified; 24 h soak and production cutover pending; the CAP-to-WIS2 hand-off exists but is off by default (both settings must be set) |
| WCMP2 metadata records | Each dataset requires a metadata record in WMO Core Metadata Profile 2 | wis2box dataset metadata and validation | DTO | Partial | Sandbox dataset exists; retain the metadata identifier, validation, canonical URL, and global discovery evidence |

### Source: WMO Manual on Impact-Based Forecasting (IBF) / No. 1124

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Forecast hazard, exposure, and vulnerability | Warnings should assess likelihood × impact, not only meteorological thresholds | IBF schema (likelihood, impact, confidence fields) in wxproducts | Warning lead | Partial | IBF records |
| Action-oriented communication | Warnings should include recommended public actions | `actions` field in CAP and IBF product | Warning lead | Implemented | CAP content |
| Impact language | Products should describe what the hazard may do, not only what it will be | Content standard in warning SOP | Warning lead | Gap | SOP document |

---

## Section C — Regional and National Obligations

### Source: CMO (Caribbean Meteorological Organisation) — Regional obligations

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Regional data sharing | Share observation data and CAP alerts with CMO and regional partners | API and CAP feed accessible to partners | DTO | Partial | Feed endpoints |
| Tropical cyclone coordination | Coordinate local interpretation with NHC and CMO during tropical events | Tropical cyclone product workflow; local briefing record | Warning lead | Partial | Bulletin records |

### Source: Grenada National Disaster Management Agency (NaDMA / NDEMA)

| Requirement | GMS implication | Digital feature | Owner | Status | Evidence |
|---|---|---|---|---|---|
| Official warning input | NDEMA depends on GMS for official hazard warning | CAP feed consumed by NDEMA; formal adoption agreement | Warning lead | Gap (informal) | Adoption agreement |
| Agency briefings during events | GMS provides briefings to EOC during hazardous events | Briefing record API (#4112); no agency dashboard | Warning lead | Partial | Briefing log |

---

## Section D — Data and Interoperability Standards

| Standard | Requirement | GMS implication | Digital feature | Owner | Status |
|---|---|---|---|---|---|
| BUFR (Binary Universal Form for Representation) | Standard format for meteorological observations | SURFACE WMO CSV → wis2box csv2bufr; BUFR records in wxproducts schema | Observations lead | Partial | Sandbox csv2bufr conversion verified; production and global-exchange evidence pending |
| IWXXM (ICAO Weather Information Exchange Model) | XML/GML format for aviation MET products | IWXXM 2025-2 METAR and SPECI encoder (`src/eregister/encoders/iwxxm.py` on the shared `src/iwxxm` module, stored at acceptance) and a TAF encoder (`src/iwxxm/taf.py`, #1492) that serves issued aviationmet TAFs at `GET /aviationmet/org/tafs/{id}/iwxxm` (#4101). XSD-checked, then Schematron (SaxonC, #4098); no transmission | Aviation MET lead | Partial | XSD check results on the stored record; encoder tests |
| GeoJSON | Geospatial product dissemination | CAP GeoJSON endpoint active | DTO | Implemented | `/api/cap/alerts.geojson` |
| RSS 2.0 | Syndicated alert feed | CAP RSS feed active | DTO | Implemented | `/api/cap/rss.xml` |
| JSON / REST API | Machine-readable data access | FastAPI public endpoints | DTO | Partial | API contracts doc |

---

## Gap Summary

| Standard area | Gaps requiring attention |
|---|---|
| ICAO aviation products | Aerodrome and wind-shear warnings: thresholds, recipients and real channels; trend forecasts, briefing dashboard, SIGMET coordination procedure, contingency procedures, QMS |
| IWXXM output | METAR and SPECI (IWXXM 2025-2) and a first TAF encoder exist but nothing transmits them; Schematron runs after the XSD check (#4098); TAF approval and amendment not built (#4111 in review) |
| WIS2 | Sandbox SYNOP publishing and BUFR conversion verified; 24 h soak, production cutover, global discovery/WDQMS evidence, WIS2Downloader, and the CAP-to-WIS2 hand-off (built, off by default) remain incomplete or unconfirmed |
| WIGOS station metadata | MBIA pilot identifier is evidenced; remaining AWS stations and Carriacou require audit or registration |
| IBF impact language | Content standard not yet in SOP |
| NDEMA formal agreement | CAP feed adoption is informal |

---

## Related Documents

| Document | Relationship |
|---|---|
| [Aviation Compliance Plan](../operations/aviation-compliance-plan.md) | Detailed digital plan for aviation MET compliance |
| [Warning and IBF Framework](../operations/warning-ibf-framework.md) | Operational warning lifecycle and IBF standard |
| [WIS 2.0 Implementation Roadmap](./wis2-implementation-roadmap-2026.md) | Reconciled publishing, consumption, station, metadata, and compliance gates |
| [WIS2 Publishing Runbook](../operations/wis2-publishing-runbook.md) | Verified sandbox procedure and production cutover checks |
| GMS Charter (kept privately by the owner) | Compliance section of programme governance |
| DTO Terms of Reference (private, held by the owner) | Section 16 — Standards and Compliance |
| [Warning Operations](./warning-operations.md) | Implemented CAP lifecycle in codebase |
