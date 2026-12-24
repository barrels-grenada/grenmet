# Verify the warning desk and the alert site

For a change to `apps/web/cap` or `apps/api/fastapi/src/cap`. The limits and the
report of [SKILL.md](SKILL.md) hold here too. Both warning sites read the same
data: walk `apps/web/gms` (port 3000) as well when the change touches what the
public reads.

## Start it with made-up data

Local Postgres and Redis run, with an empty database named `grenmet_e2e`.
Ports 8000 and 3010 are free. Leave the second and third command running.

```bash
env -i HOME="$HOME" PATH="$PATH" POSTGRES_PORT=5432 POSTGRES_DB=grenmet_e2e scripts/verification/e2e-api.sh prepare
env -i HOME="$HOME" PATH="$PATH" POSTGRES_PORT=5432 POSTGRES_DB=grenmet_e2e scripts/verification/e2e-api.sh serve
env -i HOME="$HOME" PATH="$PATH" pnpm --filter @barrelsgd/web-cap dev
node --no-warnings tests/journeys/cap-desk/hard-cases.mjs
```

The last command makes nine warnings that broke the desk before, prints the
address of each and what must be true there. It refuses any other API. Run it
again after a change: an old set stays, so read the newest cards.

The desk needs the cookie `cap_desk_session`, which `deskContext` in
`apps/web/cap/e2e/desk-session.ts` sets. `forecasterContext` signs in with only
the three warning roles: use it for a change to a button, a step or a permission.

After your own walk, stop the desk you started and run the journeys, which start it
themselves:

```bash
env -i HOME="$HOME" PATH="$PATH" pnpm --filter @barrelsgd/web-cap run test:e2e
```

A page built for the first time can miss its 15 seconds: run only that journey again.

## Try to break it

These are the faults that were found late, most frequent first.

1. **Time.** For every case, read the board, the desk page, `/`, `/map` and the
   alert's own page. Is what has not started told as starting later, what is over
   told as ended, and the time between two parts told as without a warning?
2. **Linked warnings.** Update, cancel and copy one. Which one is in effect, and
   does each page name what was replaced? A copy never ends another warning.
3. **Two people.** Open one warning in two tabs. Change or publish it in the
   first, then press every button in the second. Each is refused, says why and
   keeps what was typed.
4. **Lost answer.** Stop the API, press a button, start the API again. The page
   says it does not know, never that it worked or that it failed.
5. **Unknown is not all clear.** With the API stopped, `/` shows its last answer with
   the time of it, or says that the service cannot be reached. It never says that
   there is no warning.
6. **Order.** Update a warning twice, quickly. No older message is told after a
   newer one, on the page or in the desk's delivery table.
7. **Phone.** At 390 px the last button is above the tab bar, and nothing
   scrolls sideways with case 4.

## Say what this cannot show

Email, browser alerts, webhooks, pictures and the WIS2 hand-off are held or not
set up here. The two-step check is off. Report each as not checked if the change
touches it; staging covers the two-step check.
