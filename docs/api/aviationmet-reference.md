# aviationmet reference

**Status:** Active reference  
**Owner:** GMS (data); Barrels maintains the code  
**Last updated:** 2026-12-19

How features of `apps/api/fastapi/src/aviationmet/` work, moved out of its `AGENTS.md`
so agents load them only when they work on that feature. The AGENTS.md keeps the
invariants. Paths without a folder are files in `apps/api/fastapi/src/aviationmet/`.

## Public aerodrome weather and plain-language summary

Owner runbook, switches and cost: `docs/operations/aviation-plain-summary.md`.

### Route

`GET /api/v1/aviationmet/public/aerodrome-weather` (`aviationmetPublicAerodromeWeather`,
`summary_router.py`). ADR-0025 zone `public`: no authentication, 600 a minute per IP
(`limiter`; the GMS web app calls it server side from shared egress addresses),
`Cache-Control: public, max-age=60`, 429 documented. Body `AerodromeWeatherPublic`
(`schemas_summary.py`):

| Field | Meaning |
| --- | --- |
| `aerodrome` | Always `TGPY` today. |
| `taf` | Current issued TAF or AMD, `{text, reported_at (issue time), valid_until (valid_to)}`, or null. Source `service_taf.latest_issued_for_gmspro(aerodrome="TGPY")`: the same issuer organisation rule as GMS Pro. |
| `metar` | Current METAR or SPECI, `{text, reported_at (observed), valid_until (observed + 90 min)}`, or null. Source `src.aerodrome_reports.nearest` (wxproducts provides it; no new fetch, no module import). |
| `summary` | `{headline, now, next_hours[], hazards[], generated_at}` or null. |

The reports are returned whatever the summary does. `summary` is null when the feature is
off, either report is missing or expired, the daily cap is spent, Redis is unavailable,
or the model's answer was refused, cut off or failed a check.

### Generation (`summary.py`)

1. No `ANTHROPIC_API_KEY` or the flag `aviationmet-plain-summary` off: null, no further work.
2. Both reports needed and unexpired (the earlier `valid_until` is the limit).
3. The open transaction is ended (`end_transaction`, #2596) before anything slow.
4. Key `sha256(normalise(taf) + normalise(metar))` (`summary_check.fingerprint`; upper
   case, single spaces, no `=`). Redis hit: return it. Stored "none": return null.
5. Miss: `SET NX` lock (75 s). A caller that does not get it polls the cache up to 30 s and
   never calls. The holder re-reads the cache, then reserves a call against the day's counter
   (`summary_store.reserve_call`; past the cap the answer is null and remembered for 2 min).
6. `summary_client.generate` (below). A clean answer must pass `summary_check.rejection_reason`.
   Stored for `min(12 h, time to the earlier expiry)`; a refused, cut-off, invalid or rejected
   answer is stored as "none" for 1 h, a provider error (rate limit, 5xx, timeout) for 2 min.

Generated on a read, not by the worker: observations reach the store from outside the API and
issuing a TAF publishes no event, so no hook says "a new report arrived". If one is added
(an outbox event on METAR insert or TAF issue), call `summary.summarise` from that job and
the route becomes read-only.

### Model call (`summary_client.py`)

`anthropic.AsyncAnthropic(timeout=20, max_retries=2)`; `client.beta.messages.parse` with
model `claude-opus-5-5`, `output_config={"effort": "low"}` (thinking is always on: no
`thinking` argument), `max_tokens=4000`, `output_format=SummaryText`, `fallbacks="default"`
with beta `server-side-fallback-2026-07-01`, and the fixed `SYSTEM` text in a cached block.
`stop_reason` is read before the content: `refusal` and `max_tokens` give no summary.
`RateLimitError`, `APITimeoutError`, `APIConnectionError`, `APIStatusError` and a failed
schema validation are logged by class name only (ADR-0037) and give no summary. Each call logs
input, output, cache-read and cache-write token counts.

### Checks (`summary_check.py`)

Every number in the summary must come from the two reports (wind direction and speed, gust,
visibility in metres or kilometres, cloud height in feet, temperature, dew point, pressure,
a day, hour or minute, a probability); a converted or invented value rejects the whole
summary. Advice wording (should, avoid, safe to, recommend, cleared) rejects it too. This is a
light guard, not a decoder: a number written as a word is not seen, which the prompt forbids.

### Tests and eval

`tests/aviationmet/test_summary.py` (service), `test_summary_check.py`, `test_summary_route.py`,
`test_summary_client.py`; fixtures `tests/fixtures/tgpy_reports.json` (ten real-format reports).
`scripts/eval_taf_summary.py --i-accept-cost` is the billed offline eval; never run it from CI.
