# Aviation MET Digital Compliance Plan

**Status:** Draft  
**Owner:** GMS (operational content); maintained by Barrels Grenada  
**Last updated:** 2026-12-16

> **Built since this plan (checked in the code on 2026-12-16, origin/dev).** The "Current status" lines below are from August 2026 unless marked. Since then: METAR, SPECI and TAF drafts with
> advisory coding checks in wxproducts (`src/iwxxm/aviation_rules.py`, shown in the
> composer and on the TAF desk); METAR and SPECI keyed and validated in eRegister, with an IWXXM 2025-2 encoder
> that stores the XML at acceptance ([eRegister WMO conformance](eregister-wmo-conformance.md));
> a first IWXXM TAF encoder (`src/iwxxm/taf.py`, #1492), served for issued aviationmet TAFs at `GET /aviationmet/org/tafs/{id}/iwxxm` (#4101);
> aerodrome and wind-shear warnings with an optional second-person check (an organisation setting, off by default), amendment, and an insert-only
> transmission log in `src/aviationmet` ([ADR-0079](../adr/0079-airport-and-met-ecosystem.md)),
> with a desk at `/wxproducts/warnings` in gaa-admin; a briefing record and a SIGMET
> coordination log in `src/aviationmet/service_briefing.py` (#4112, API only, insert-only,
> kept two years); IWXXM Schematron run after the XSD check (`src/iwxxm/schematron_check.py`, #4098).
> Not built: TAF approval and amendment workflow (#4111, in review), forecast verification
> (#4113, in review), warning thresholds and notification recipients, any real transmission
> channel (AFTN, ATIS), a briefing dashboard or screen, and a SIGMET coordination procedure.

| Field | Detail |
|---|---|
| **Version** | 1.0 |
| **Status** | Draft |
| **Owner** | Aviation MET Lead |
| **Review** | DTO, Forecasting Unit |
| **Standards** | ICAO Annex 3, PANS-MET (Doc 10157), ICAO Doc 9859 |
| **Last reviewed** | June 2026 |

> **Scope:** The digital requirements for GMS aviation meteorological services. For the full compliance gap mapping see [Compliance Traceability Matrix](../internal/compliance-traceability.md). For aviation product metadata see [Product Catalogue](../internal/product-catalogue.md).

---

## 1. Mandate

GMS is the designated meteorological authority for Maurice Bishop International Airport (MBIA) and Grenada airspace under ICAO Annex 3. This means GMS is accountable — legally and operationally — for the quality, timeliness, and accuracy of aviation meteorological products issued in support of international air navigation.

Aviation MET is not a secondary function. Digital modernisation of these products is a compliance requirement, not an enhancement.

---

## 2. Products in Scope

| Product | Code | ICAO basis | Schedule | Archive required |
|---|---|---|---|---|
| METAR | `GMS-AV-METAR` | Annex 3 §4.3 | Every 30 or 60 minutes (schedule per operational agreement) | Yes — permanent |
| SPECI | `GMS-AV-SPECI` | Annex 3 §4.4 | When threshold conditions met | Yes — permanent |
| TAF | `GMS-AV-TAF` | Annex 3 §5 | Every 6 hours (or per MBIA operational agreement) | Yes — permanent |
| TAF Amendment | `GMS-AV-TAF-AMD` | Annex 3 §5.5 | When forecast deteriorates | Yes — permanent |
| Aerodrome Warning | `GMS-AV-AWY` | Annex 3 §7.3 | When defined thresholds met | Yes — permanent |
| Wind Shear Alert | `GMS-AV-WSA` | Annex 3 §7.4 | When LLWS observed or forecast | Yes — permanent |
| Aviation Briefing | `GMS-AV-BRIEF` | PANS-MET §6 | On request and pre-flight | Yes — 2 years minimum |
| Trend Forecast | `GMS-AV-TREND` | Annex 3 §6 | Appended to METAR when applicable | Assess operational need |

---

## 3. Digital Requirements by Product

### 3.1 METAR and SPECI

**What digital implementation must deliver:**

| Requirement | Detail |
|---|---|
| Structured composition | Forecaster composes or validates each METAR/SPECI in a structured tool — not free text |
| Field validation | Wind, visibility, weather, cloud, temperature, dewpoint, pressure validated against ICAO encoding rules before transmission |
| Timestamp | Auto-recorded at observation time (UTC) and at encoding time |
| Author record | Issuing observer/encoder ID recorded on every report |
| Transmission log | Record of transmission to AFTN, ATIS, and other recipients |
| Archive | Every METAR and SPECI stored permanently with encoding, transmission record, and any corrections |
| Correction audit | Any correction (COR) issued must reference the original and record the reason and responsible person |
| Public API | METAR/SPECI available via structured API endpoint |

**Current status (2026-12-16):** Partial. Composition and validation exist in wxproducts and eRegister; IWXXM 2025-2 encoding is stored at acceptance. The transmission log to AFTN and ATIS is not built.

**Gap closure plan:**

| Action | Owner | Target |
|---|---|---|
| Aviation product composition UI in gaa-admin | DTO / Developer | H2 2026 |
| METAR field validation against Annex 3 encoding rules | DTO | H2 2026 |
| Transmission log to AFTN and ATIS | Aviation MET lead + DTO | H2 2026 |
| Archive endpoint and search in gaa-admin | DTO | H2 2026 |

---

### 3.2 TAF

**What digital implementation must deliver:**

| Requirement | Detail |
|---|---|
| Structured drafting | TAF drafted in a structured tool with field-level validation |
| Review and approval | TAF reviewed by a second qualified person before transmission |
| Amendment tracking | Amendments (AMD) linked to the original TAF; reason and delta recorded |
| Cancellation | Formal cancellation (CNL) recorded and transmitted when required |
| Archive | All TAFs, amendments, and cancellations archived with full authorship and timestamps |
| Lead time record | Time between forecast valid start and issuance time recorded for verification |
| Public API | Current and recent TAFs available via structured API |

**Current status (2026-12-16):** Partial. The API lifecycle is built (#4101: draft, second-person check, issue, AMD, CNL, archive, lead time) in `src/aviationmet`, drafts with coding checks exist in wxproducts, and a first IWXXM TAF encoder exists (no route calls it). The gaa-admin screens, the wxproducts composer link and IWXXM output are not yet built.

**Gap closure plan:**

| Action | Owner | Target |
|---|---|---|
| TAF drafting and amendment workflow in gaa-admin | DTO / Developer | H2 2026 |
| Second-person review (optional, an organisation setting; never required, owner 16 Dec 2026) | DTO | Setting done; self-issue opens with the follow-up contract migration (#4115) |
| TAF archive with amendment history | DTO | H2 2026 |
| Lead time auto-calculation for verification dashboard | DTO | H2 2026 |

---

### 3.3 Aerodrome Warnings

**What digital implementation must deliver:**

| Requirement | Detail |
|---|---|
| Formal issuance | Every aerodrome warning issued through the system — not verbal only |
| Threshold documentation | Warning thresholds (wind speed, visibility, CB, wind shear, etc.) documented in SOP and enforced in tool |
| Cancellation | Formal cancellation or all-clear issued and recorded |
| Notification | Warning delivered to ATC, GAA operations, airlines, and ground handlers with timestamp |
| Archive | All aerodrome warnings archived permanently with lifecycle history |

**Current status (2026-12-16):** Partial. `src/aviationmet` has the issue, check, cancel, amend and expiry lifecycle, an optional second-person rule (organisation setting, off by default), and an insert-only transmission log. The gaa-admin desk is at `/wxproducts/warnings`. Still open: thresholds from the SOP, notification recipients and channels, and the ICAO verification.

**Gap closure plan:**

| Action | Owner | Target |
|---|---|---|
| Aerodrome warning module in gaa-admin (built as its own module, not linked to CAP; #2884, #2885) | DTO / Developer | Done |
| Threshold table documented in SOP | Aviation MET lead | Q3 2026 |
| Notification list configured (ATC, GAA ops, airline duty contacts) | Aviation MET lead | Q3 2026 |
| ICAO verification that aerodrome warning gap is closed | Aviation MET lead | Q4 2026 |

---

### 3.4 Aviation Briefings

**What digital implementation must deliver:**

| Requirement | Detail |
|---|---|
| Briefing record | Every formal briefing (to pilot, airline, ATC, or airport) recorded with recipient, time, and content summary |
| Digital briefing dashboard | Consolidated view of current METAR, TAF, aerodrome warnings, and NWP for briefing support |
| Archive | Briefing records retained for a minimum of 2 years |

**Current status (2026-12-16):** Partial. The briefing record is built (`src/aviationmet/service_briefing.py`, `briefing_router.py`, #4112): recipient type and name, aerodrome, channel, time and summary, insert-only and kept two years. The SIGMET coordination log is built in the same module. No gaa-admin screen and no digital briefing dashboard yet.

---

### 3.5 IWXXM Readiness

IWXXM (ICAO Weather Information Exchange Model) is the XML/GML standard for encoding aviation meteorological products for machine exchange. It is the ICAO-mandated format for SWIM (System-Wide Information Management).

**Current requirement:** Not immediately mandatory for MBIA operations, but GMS should build toward IWXXM output as part of regional and WMO interoperability.

**Current status (2026-12-16):** Encoders exist for METAR and SPECI (IWXXM 2025-2, XSD-checked when the schemas are installed) and for a first TAF slice (`src/iwxxm/taf.py`). IWXXM Schematron runs after the XSD check (`src/iwxxm/schematron_check.py`, #4098) when the rule bundle is installed. No IWXXM product is transmitted.

| Action | Owner | Target |
|---|---|---|
| Confirm with CMO and ICAO CAR/SAM which IWXXM products are regionally mandated | Aviation MET lead | Q3 2026 |
| IWXXM encoding assessment — what wxproducts schema elements map to IWXXM | DTO | Q4 2026 (METAR, SPECI and a first TAF slice built; see status above) |
| IWXXM pilot output for METAR/SPECI | DTO | Year 2 |

---

## 4. Quality Management Requirements

ICAO requires an operational quality management system (QMS) for aviation MET services. Digitally, this means:

| QMS requirement | Digital implementation |
|---|---|
| Product traceability | Author ID, timestamps, and approval record on every product |
| Correction and amendment log | Linked audit trail — every correction references original |
| Error and near-miss reporting | Aviation weather incident log in gaa-admin |
| Performance review | Monthly aviation product performance report |
| Staff qualification records | Aviation MET staff authorisations documented |
| Calibration / maintenance records | Not yet in scope — physical instruments; note for Phase 3 |

**Post-event review** is required for any weather-related aviation incident or significant operational disruption. Records are retained permanently.

---

## 5. Contingency Procedures

If the primary digital system is unavailable, aviation MET operations must continue using backup procedures.

| Scenario | Backup procedure |
|---|---|
| Admin-gms dashboard unavailable | METAR/SPECI encoded manually; transmitted via phone/AFTN backup; handwritten record |
| Database unavailable | Manual log; retrospective entry when system restored |
| Internet outage | AFTN backup maintained; fax/phone contacts for ATC and GAA |
| Power outage | UPS for critical workstations; paper backup forms |

Backup procedures are documented in full in the Aviation SOP (see [SOP Index](./sop-index.md)).

---

## 6. Current Compliance Status Summary

| Area | Status | Priority |
|---|---|---|
| METAR/SPECI composition and validation | Partial | High |
| METAR/SPECI archive | Partial | High |
| TAF drafting and amendment | Partial (drafting only) | High |
| TAF archive | Gap | High |
| Aerodrome warnings | Partial (lifecycle built; thresholds and channels open) | Critical |
| Wind shear alerts | Partial (same lifecycle; thresholds open) | High |
| Aviation briefing records | Partial (record API built; no screen) | Medium |
| Aviation dashboard | Gap | Medium |
| QMS audit trail | Partial (CAP domain only) | High |
| IWXXM output | Partial (METAR, SPECI, TAF encoders; nothing transmitted) | Low (Year 2) |
| Contingency procedures | Gap — SOP not documented | High |

---

## 7. Regulatory Contact

| Organisation | Contact point | Purpose |
|---|---|---|
| GCAA (Grenada Civil Aviation Authority) | Director of Civil Aviation | Regulatory authority; ICAO Annex 3 oversight |
| CMO (Caribbean Meteorological Organisation) | Technical Services | Regional coordination; ICAO CAR/SAM support |
| ICAO NAM/CAR Regional Office | As required | Annex 3 and PANS-MET compliance queries |

---

## Related Documents

| Document | Relationship |
|---|---|
| [Compliance Traceability Matrix](../internal/compliance-traceability.md) | Full ICAO/WMO obligations gap table |
| [Product Catalogue](../internal/product-catalogue.md) | Aviation product metadata and status |
| [SOP Index](./sop-index.md) | Aviation MET SOPs |
| [Quality and Verification Framework](./quality-verification-framework.md) | Aviation product performance metrics |
| [Warning Operations](../internal/warning-operations.md) | CAP lifecycle that aerodrome warnings will integrate with |
