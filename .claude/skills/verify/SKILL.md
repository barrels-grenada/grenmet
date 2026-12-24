---
name: verify
description: "Use when a change to an app screen or an API route is built and before saying it is done or committing it, or the user says verify it or check it works. Exercises the change in the running app, tries to break it and reports what was and was not checked."
---

# Verify

**Does not apply** when the diff is only docs, only tests or only generated
files. Say so and stop.

## Limits

Local addresses only, never staging or production. Submit, send, issue or
publish only on the stack that `scripts/verification/e2e-api.sh` starts, because
it refuses real email. On any other running stack, only read.

That script does not reset every setting, so before `prepare`, `serve` or a
journey, in each terminal you use, print the names (never the values) of what
could point elsewhere:

```bash
compgen -e | grep -Ei '_DATABASE_URL$|^E2E_|^STAGING_E2E_|^FIRST_SUPERUSER'
ls apps/api/fastapi/.env.local
```

Go on only when the first prints nothing and the file does not exist. Otherwise
`unset` the names in that terminal; with an `.env.local`, use a checkout without
one. The weather databases then stay unconfigured: report weather writes as not
checked, unless you set their addresses to empty databases made for this walk.

## Steps

1. **Find the app and port** in `docs/ports.md`. Ask what already answers:

   ```bash
   curl -fsS http://localhost:8000/api/v1/utils/health-check/
   curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3003
   ```

   If the check needs a sign-in or a write, use the journeys' own stack (see
   Limits and step 2) from the start: the shared development stack refuses the
   test person. Otherwise use a running server as it is, and start a missing one
   with the `preview` skill. If the ports are taken, that part is not checked.
   Never start a second one or stop one you did not start. A running server may
   serve another checkout: if it does not have your change, that is not checked.

2. **Sign in** only as the journeys' seeded test person (`tests/kit/accounts.ts`;
   walks in `apps/web/<app>/e2e` and `tests/journeys`, run as in
   `docs/web/development.md`, "Browser journeys"). Never a real account; never
   print a password or token; never read an env file to get one. If the running
   stack refuses the test person, report the signed-in walk as not checked.

3. **Walk the changed screen** at 390 and 1280 px, light and dark (also the
   app's own theme switch), and look at each image. For a public page:

   ```bash
   ~/.local/bin/heavy pnpm exec playwright screenshot --viewport-size=390,844 --color-scheme=dark http://localhost:3003 /tmp/verify-390-dark.png
   ```

4. **For an API change** call the real route with valid parameters and compare
   with the access the route declares. A `public` route needs no sign-in, but
   still refuses a missing or wrong token or signature where it takes one. A `me`
   route answers 401 signed out. An `org` or `admin` route answers 401 signed
   out, 404 to somebody outside the organisation, 403 to a member without the
   permission, and succeeds with it. The 404 is for a record of another
   organisation; a route that takes the organisation as a parameter, like the
   one below, may answer 403 instead. The route's own `AGENTS.md` and tests win
   over this list: never loosen a route to match it.
   A 422 means the call was wrong, not that access was checked. Signed out:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' 'http://localhost:8000/api/v1/auth/org/roles?organisation_id=<id>'
   ```

5. **Try to break it**, whichever apply: empty; very long; the same button
   twice; back in the middle; no signal; signed out; no permission; a second
   person at the same time.

6. **Weather and warnings also:** Grenada time against UTC; midnight; a warning
   that starts or ends at the minute of issue; nothing in force against unknown
   (never shown as all clear).

7. **Report** what you ran, what you saw and what you did not check. Report a
   failure with its output, then fix it and walk again. Other heavy jobs also go
   through `~/.local/bin/heavy`.
