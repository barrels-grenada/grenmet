"""Forecast verification (#4102): published forecasts scored against observations.

First slice: MBIA (station 78958). A nightly job matches each day's published
forecast to the approved eRegister record and stores both sides, the errors and
persistence; one organisation read route returns the days and the measures.

- The forecast is national (GMS confirmed); the observation is one station. The
  scores say how the national forecast fared at MBIA, never how accurate the
  forecast is nationally. ``docs/operations/forecast-quality.md`` has the limits.
- Matched: the evening outlook of the day before (its Day 1: maximum, minimum of the
  night after, rain and wind; and the minimum of its Tonight), newest revision published before the day began. Late
  revisions never create skill. Approved observations only; a day without a
  recorded extreme or a 24 hour rainfall total has no score for it, never zero.
- Rain: observed rain is a 24 hour total of 0.2 mm or more (WMO rain day); the
  forecast calls for rain on Medium or High, or 50 % and over. Both are
  provisional until GMS defines the rain chance event.
- Reads both sides through ``src/verification_sources.py`` (ADR-0077): wxproducts
  and eRegister register their sources from their manifests.

TAF verification (``taf/``, ``taf_service.py``): the TAFs an organisation issued
scored against METARs and SPECIs by the method of the CIMH and NWS Aviation Verify
program, on request and never stored. ``docs/operations/taf-verification.md``.
"""
