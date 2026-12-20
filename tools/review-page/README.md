# review-page

Per-PR filmstrip of an app's key flows (issue #4016, slices 1 and 2).

```bash
node tools/review-page/run.mjs --pr <n> --staging --app bookings --app account
node tools/review-page/run.mjs --pr <n> --base-url http://localhost:3010 --app bookings
```

- Flows live in `apps/web/<app>/review-flows.json` (steps: goto, click, fill, expect; see `flows.mjs`).
- Per step: phone (390x844) and desktop (1280x900) screenshots, redirect hops, time, console and network errors; per flow a Playwright trace, kept for `--base-url` runs only (staging runs trace nothing: the Access token would end up in the trace). The PR comment links each trace with a trace.playwright.dev viewer link.
- Output goes to `design-review/review/pr-<n>/<sha>/`, served at `http://marcus100:8472/review/pr-<n>/<sha>/`; one PR comment (marker `<!-- review-page -->`) is created or updated. `--no-comment` skips it.
- Staging sits behind Cloudflare Access. Give the tool a service token: env `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET`, or the local gitignored file `~/.config/grenmet-factory/staging-access-token` (client id on line 1, secret on line 2); never commit it. `CF-Access-Client-Id` and `CF-Access-Client-Secret` go only on requests to https hosts that are exactly `staging.barrels.gd` or end in `.staging.barrels.gd` (no port, userinfo, http or look-alike host; the same rule as `onStagingHost` in `scripts/production/smoke.mjs`). `--base-url` local targets get no token. Hop URLs are stripped of credentials.
- Tests: `node --test tools/review-page/review-page.test.mjs`.
- Visual baselines: run `--update-baseline` against dev to store its screenshots under `<root>/baseline/` (same app, flow, viewport and step names); later runs compare each screenshot, mark changed steps in the filmstrip and PR comment with a diff percentage, and say when a step has no baseline yet. A pixel counts as changed when a channel moves by more than 8 of 255. No image library: `baseline.mjs` decodes PNGs with `node:zlib`. `--no-baseline` skips the comparison.
