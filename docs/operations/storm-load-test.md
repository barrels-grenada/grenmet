# Storm load test on staging

**Status:** Prepared, never run  
**Owner:** Barrels Grenada engineering  
**Last updated:** 2026-12-27  

The question: how many page views a second does the weather site carry before pages or
the staff side get slow? `scripts/ops/staging-load.mjs` opens the pages that storm visitors
open, at 2, 5, 10 and then 20 a second, three minutes each. It only reads, and it reaches
staging only.

It measures this mix of page views and checks. It does not measure many tabs that stay
open, which each ask and read themselves again.

## What staging and live share

| | Shared? | From |
| --- | --- | --- |
| Server | No, each has its own of the same size, 2 vCPU and 4 GB, so a result holds for live | [infrastructure](../infrastructure.md) |
| Database and Redis | No, both run on each server | [infrastructure](../infrastructure.md) |
| Cloudflare zone `barrels.gd` | Yes. The test sends at most 6,660 requests in 12 minutes and none reaches a Worker | [proxy runbook](cloudflare-proxy.md) |
| Sentry allowance | Assumed yes. An overloaded site reports each failed read, so the test ends after 20 failures | `src/lib/report-error.ts` |
| Home connection of the machine that runs it | Yes, if the public weather stack runs on that machine | [weather on marcus100](weather-marcus100.md) |

As a guard the test also asks the live site for its health every ten seconds, as the
monitors do, and stops when two answers in a row are slow or fail. Live gets no other request.

## Run it

1. At a quiet hour, with no release under way. Pause staging updates, so that no deploy falls into it.
2. On a machine that holds the Cloudflare Access pass for staging, set in the shell
   `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`. Never type them into the command.
3. See the plan, then run it. The outer `timeout` is a second stop:

   ```bash
   node scripts/ops/staging-load.mjs
   timeout --signal=INT --kill-after=30 840 node scripts/ops/staging-load.mjs --run
   ```

4. On the staging server, keep `docker stats` open beside it: the container that reaches its
   limit first is the bottleneck.
5. Let staging updates run again.

Ctrl+C ends it at once. It stops by itself after 20 failures (a page that says "Alerts unavailable" is one), with 60 requests waiting, when
95 of 100 answers are not under 4 seconds, when the staff side or live is slow twice in a row,
or after 13 minutes.

## Read the result

It prints one line per step and writes a JSON file. `perSecond` counts all requests:
of every five, four open a page (`pagesPerSecond`) and one is the check of an open page. The highest step with `"carried": true` is
what the site carries. Run it once on the release without shared answers
(`apps/web/gms/src/lib/shared-read.ts`) and once with them: the difference is what they give. A release from before that has no
`/api/alerts/version`; the test then leaves it out and says so (`paths` in the file).
The pages get as many requests as in a release that has it, so the two runs can be compared.
It does not measure browsers, pictures or Cloudflare, and the views come from one place.

| Date | Release | Highest step carried | Stopped by |
| --- | --- | --- | --- |
| none yet | | | |
