# Plain-language TAF and METAR summary (owner runbook)

**Status:** Built, switched off  
**Owner:** Barrels Grenada engineering (the data is GMS's, ADR-0033)  
**Last updated:** 2026-12-19

The first feature that calls a paid AI model. The public GMS page
`/services/aviation/metar-taf` can show a short plain-English summary of the
current TAF and METAR for Maurice Bishop International (TGPY), beside the official
reports. Until you do the steps below it costs nothing: no call is made and the page
shows the reports exactly as it would without the feature.

The summary is for the public, never for flight planning. The card always carries
the words "Plain-language summary written by AI from the official report. For flight
planning use the official TAF/METAR." and the official reports. A summary is never
shown for an expired report.

## Turn it on

It needs both switches. With either missing, nothing is called.

1. **Add the key.** Create an API key in the Anthropic Console
   (<https://console.anthropic.com/settings/keys>), set a monthly spend limit there
   first (a limit of 50 US dollars is far above the estimate below), and add it as the
   API's `AVIATIONMET_ANTHROPIC_API_KEY` secret in the **staging environment** first. Never put
   it in a file in the repository.
   - **Environment secret only, never a repository secret** (`docs/agents/factory.md` forbids
     an Anthropic key in repository secrets). The reason: when a job names an environment
     whose secret is missing, GitHub falls back to a repository secret of the same name, so a
     repository copy would reach production without anyone adding it there. The name is
     `AVIATIONMET_ANTHROPIC_API_KEY`, not `ANTHROPIC_API_KEY`, so a stray variable of the SDK's
     own name (or a CLI login on a machine) is never picked up: the code passes this key to the
     client explicitly and the SDK then reads no other credential.
   - Deploy wiring: the API and the worker read the variable `AVIATIONMET_ANTHROPIC_API_KEY`
     (`apps/api/fastapi/src/aviationmet/config.py`). Passing a new secret into the
     container needs one line each in `scripts/production/render-env.py` (the optional
     secrets list), `.github/workflows/deploy.yml` and `scripts/ci/environment-settings.json`.
     Those are owner-merge files and are **not** part of this change, so add them
     (or ask for that follow-up) before the secret reaches staging.
2. **Create the flag.** In the admin console, Feature flags, create
   `aviationmet-plain-summary`: enabled, audience `everyone`, environments set to
   `staging` first, success metric "summary cards served per day, no wrong figure
   reported". The flag cache is 30 seconds.
3. **Look at it.** Open `/services/aviation/metar-taf` on staging. The reports show at once.
   The first read of a new report pair queues the summary for the worker (a job that runs
   every 15 seconds); reload after a minute and the card appears, once both a current TAF and
   a current METAR exist. The worker needs the same key and flag as the API. Read it against the reports. The
   logs show one line per call: `aviationmet summary usage: input=… output=… cache_read=…`.
4. **Run the eval once** (optional but recommended, billed, about 20 US cents):
   `cd apps/api/fastapi && AVIATIONMET_ANTHROPIC_API_KEY=… uv run --frozen --package fast-back python scripts/eval_taf_summary.py --i-accept-cost`.
   It checks ten real-format reports and exits 1 if any summary holds a number that is
   not in its source.
5. Add `production` to the flag's environments when you are satisfied.

## Turn it off

Either one is enough, and neither needs a deploy:

- Switch the flag `aviationmet-plain-summary` off (30 seconds), or
- remove the `AVIATIONMET_ANTHROPIC_API_KEY` secret, or
- set `AVIATIONMET_SUMMARY_DAILY_CALL_CAP=0`.

The card disappears, the reports stay. Summaries already stored expire by themselves
and are not shown while it is off.

## What stops it overspending

| Control | Effect |
| --- | --- |
| Two switches | Flag and key both required; default off. |
| Cache | One call per distinct pair of reports (sha256 of the normalised text), kept until the earlier report expires, at most 12 hours. A thousand visitors cost one call. |
| Never in a request | A page read only returns the reports and what is stored, and queues a missing summary for the worker job `generate_summaries`. A slow or failing model cannot slow or break the page. |
| One caller | A Redis lock: while the worker is calling for a pair, nothing else calls for it. |
| Daily cap | `AVIATIONMET_SUMMARY_DAILY_CALL_CAP`, default 200 attempts a UTC day, counted before each attempt (a failed or timed-out attempt uses its place; the client makes no hidden retries); then no summary until tomorrow. |
| Memory of failure | A pair that was refused, cut off or rejected is not asked again for an hour; a provider error for two minutes. |
| No Redis | No call at all (the counters cannot be read). |
| Anthropic limit | The spend limit you set in the Console is the last line. |

## Cost estimate

Model `claude-opus-5-5`: 4 US dollars per million input tokens, 20 per million output
tokens. These token counts are estimates, not measurements: no billed call has been
made while building this. Read the real ones from the usage log line after a week and
replace this table.

| Item | Arithmetic |
| --- | --- |
| Input per call | system prompt about 520 tokens plus the two reports about 200 = 720 tokens; 720 / 1,000,000 x 4 = 0.0029 |
| Output per call | answer about 300 tokens plus low-effort thinking about 700 = 1,000 tokens; 1,000 / 1,000,000 x 20 = 0.0200 |
| One call | 0.0029 + 0.0200 = about 0.023 US dollars (prompt caching would save a little more; not counted) |
| Calls per day | a new pair whenever the METAR changes (24 hourly plus about 2 SPECI) or a TAF is issued (4 routine plus about 1 amendment) = about 31, say 32 with retries |
| Per day | 32 x 0.023 = about 0.74 US dollars |
| Per month | 0.74 x 30 = about **22 US dollars** |
| At the daily cap, typical calls | 200 x 0.023 = 4.60 a day = 138 a month |
| Hard ceiling | cap 200 attempts x (0.0029 + 4,000 output tokens x 20 / 1,000,000 = 0.080) = 16.6 a day = about 500 a month, only if every attempt used the whole 4,000-token limit. Each attempt is one request with no SDK retry; a refusal that the API re-runs on its fallback model inside the same attempt is billed at that model's own rates, which this estimate does not include |

If the first week shows more than about 40 calls a day, the cause is reports changing
more often than expected; lower the cap rather than the quality.

## When something looks wrong

- No card although both switches are on: check the page shows both a METAR and a TAF
  (a missing or expired one means no summary), then the log for
  `aviationmet summary skipped: cache unavailable` (Redis), `daily call cap reached`,
  or `rejected` (the model wrote a number not in the report; it is then not asked again
  for an hour).
- A wrong figure on the card: switch the flag off first, then tell engineering the
  report time so the pair can be checked.
- Refused by the model (`refused` in the log): normal for an occasional request; the
  API re-runs it on Anthropic's fallback model inside the same attempt.
