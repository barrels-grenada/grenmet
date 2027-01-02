# Cloudflare proxy runbook (public sites behind Cloudflare, free plan plus Advanced Certificate Manager)

**Status:** Staging has had the `CLOUDFLARE_PROXY_ENABLED` switch on since 1 Nov 2026; production has had it on since 17 Nov 2026; the origin firewall step (4) was applied on 18 Nov 2026. External acceptance checks of 6 Dec 2026 (#2223): 9 pass, 1 not run on 6 Dec 2026 and run since (see below). Every public host is proxied, origin ports 80 and 443 time out from outside Cloudflare, HTTP redirects to HTTPS, and cache rules are applied. HSTS is present on the app hosts but not on `admin.barrels.gd` (behind Cloudflare Access). The TLS mode was read in the dashboard on 7 Dec 2026: Full (strict). The forged `X-Forwarded-For` check from a second network was run by the owner on 9 Dec 2026 (about 01:20 UTC) against `POST /api/v1/auth/token` in production: from the home line the answers were `400` five times, then `429`; with forged `X-Forwarded-For`, `X-Real-IP` and `X-Visitor-IP` headers the home line still got `429`; a second network (the staging server's public address) got `400` seconds later. The limit is counted per visitor and forged headers change nothing (#2223). The 7 Dec 2026 review found the live rules that differ from the scripts (#2941).  
**Owner:** Barrels Grenada engineering (operator: repository owner)  
**Last updated:** 2026-12-07 (Cloudflare review: TLS mode read, Always Use HTTPS stays on; #2223, #2941)  
**Issue:** #859 (the pairing documented in #544)

Before the proxy was switched on (staging 1 Nov 2026, production 17 Nov 2026), every `*.barrels.gd` and `*.staging.barrels.gd` hostname resolved straight to
its DigitalOcean droplet ("DNS only", grey cloud). This runbook puts the droplet
hostnames behind Cloudflare's proxy (orange cloud), so Cloudflare absorbs floods
and hides the droplet's address, without breaking per-visitor rate limits.

## The six things that change together

Missing one of the first five either puts every visitor in one shared rate-limit
bucket or lets a visitor choose their own address. Do them in the order below.

| # | Change | Where | Switch |
| --- | --- | --- | --- |
| 1 | Hostnames proxied (orange cloud) | Cloudflare dashboard, DNS | Owner, per record |
| 2 | Traefik trusts `X-Forwarded-For` only from Cloudflare's published ranges | `infra/docker/docker-compose.deploy.yml`, ranges in `infra/cloudflare/ip-ranges.txt` | `CLOUDFLARE_PROXY_ENABLED` |
| 3 | Visitor address counted 2 hops from the right (Cloudflare, then Traefik) on the API and the web hosts that forward it (events, bookings, weather, mbia) | `render-env.py` sets `VISITOR_IP_PROXY_HOPS` | `CLOUDFLARE_PROXY_ENABLED` |
| 4 | Only Cloudflare's ranges may reach 80/443 on the droplet | DigitalOcean Cloud Firewall, `scripts/production/cloudflare-origin-firewall.py` | Owner runs the script |
| 5 | **Origin gate:** only *our* zone may use Cloudflare's addresses. Cloudflare adds a secret header to every request (Transform Rule); Traefik answers 403 to a Cloudflare-address connection without it, so another Cloudflare customer's Worker cannot reach the droplet and pick its own `X-Forwarded-For`. Required before production. | `scripts/production/cloudflare-origin-header.py` (Cloudflare side), `render-env.py` and the `origin-gate` router (Traefik side), secret `CLOUDFLARE_ORIGIN_SECRET` | `CLOUDFLARE_PROXY_ENABLED` plus owner runs the script |
| 6 | Cache static assets, and the public storm feeds for about a minute (decision 2), only when the origin's `Cache-Control` marks them cacheable (no header: not cached); never staff hosts, signed-in requests or any other API path | Cloudflare cache rules, `scripts/production/cloudflare-cache-rules.py` | Owner runs the script |

### What `CLOUDFLARE_PROXY_ENABLED` changes

It is a GitHub **environment variable** (Settings → Environments → `staging` or
`production` → Variables), read by `.github/workflows/deploy.yml` and turned into
settings by `scripts/production/render-env.py`. Unset or `false` is today's
behaviour. Anything other than `true`/`false` stops the deploy.

| Setting | Off (unset or `false`) | On (`true`) |
| --- | --- | --- |
| Traefik forwarded headers (`websecure`) | `insecure=false`: trusted from nobody (Traefik's own default) | `trustedIPs=` the vendored Cloudflare ranges |
| Traefik per-client cap of 100 requests in flight | Keyed on the connecting address (`depth=0`) | Keyed on the address Cloudflare appended (`depth=1`) |
| `VISITOR_IP_PROXY_HOPS` (API, web-events, web-gms, web-bookings) | `1` | `2` |
| Let's Encrypt challenge | TLS challenge on 443 (today) | HTTP challenge on 80 (Cloudflare ends TLS in front of the droplet, so the TLS challenge cannot reach Traefik) |
| Origin gate (`origin-gate` router, top priority) | Rule `ClientIP(255.255.255.255/32)`: matches nothing | 403 for a connection from a Cloudflare range without `X-Barrels-Origin: <CLOUDFLARE_ORIGIN_SECRET>` (or `_PREVIOUS`); a deploy with the switch on and no secret stops before anything changes |
| `X-Barrels-Origin` request header | Removed before any app sees it | Removed before any app sees it |

Direct connections from addresses outside Cloudflare are never matched by the
gate: Traefik does not trust their forwarded headers at all, so they cannot pick
a bucket either way. The gate does match visitors who reach a **grey** record
from a Cloudflare address: people using Cloudflare WARP (1.1.1.1 with WARP) or
iCloud Private Relay can exit through Cloudflare's ranges, and with the switch
on they get 403 until the record is orange (see the lockout window below).

The secret sits in the Traefik router rule, so anyone who can read the droplet's
container labels or the Traefik dashboard (SSH tunnel and basic auth) can read
it; that is already root-equivalent access.

### When the switch and the DNS records disagree: the lockout window

The switch acts on the whole droplet, and the orange cloud is a separate click
in Cloudflare, so for a short time they disagree, on the way in and on the way
back. Nobody can **choose** an address in either state (forwarded headers from
anyone Traefik does not trust are dropped), but rate limits are **shared**, so
one person can **lock everyone else out**:

| State | What is shared | What one abuser can do |
| --- | --- | --- |
| Switch on, records grey (or visitors whose DNS still points at the droplet) | Visitors using Cloudflare WARP or iCloud Private Relay leave the internet from Cloudflare's addresses, so the origin gate refuses them (403) until the record is orange. For everyone else: Traefik's per-client cap: every direct visitor gets the same empty key, so 100 requests in flight in total. Events, bookings and weather send no visitor address to the API (no Cloudflare entry to read), so their limits key on the web container: for example 5 weather alert sign-ups a minute for everyone. The API's own direct limits (sign-in) still key on each visitor. | Hold 100 slow requests and stall the droplet's sites for everyone; or use up a shared sign-up or booking-code limit. (WARP and Private Relay users are refused outright, no abuser needed.) |
| Switch off, records orange | Traefik does not trust Cloudflare, so every visitor appears as a Cloudflare edge: Traefik's cap, the API's limits and the web hosts' limits all key per edge. Most visitors from Grenada arrive through the same one or two edges. | Lock out everyone on their edge: sign-in, sign-ups, booking codes, the in-flight cap. |

So keep the window to a couple of minutes, at a quiet hour, with the
preparation done the day before (order of work, steps 1 to 4 and the time to
live in step 5), and do the rollback in one sitting too.

**Babydoll** (`babydoll.barrels.gd`), **Elections**, the Barrels homepage and
`commit.barrels.gd` are static sites on Cloudflare Pages since the cutover of
15 to 16 Nov 2026 ([exit plan](vercel-exit-plan.md)), not on the droplets:
leave their records exactly as they are. Babydoll makes no API calls any more,
so it has no `VISITOR_IP_PROXY_HOPS` to set. The weather droplet
(SURFACE, wis2box) is out of scope.

## Before you start: owner decisions

1. **Decided 2026-10-31: pay for Advanced Certificate Manager (about US$10 a
   month) so staging is proxied and tested first.** Cloudflare's free
   certificate (Universal SSL) covers `barrels.gd` and one level below it
   (`events.barrels.gd`), **not** `events.staging.barrels.gd`. Proxying a staging
   hostname without another certificate makes browsers refuse it
   ([Cloudflare: Universal SSL limitations](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/)).
   Advanced Certificate Manager is a paid add-on on the `barrels.gd` zone; the
   zone itself stays on the free plan. Step 1 of the order of work orders the
   certificate. Keep the subscription while any staging record is proxied; if
   it is ever cancelled, grey every staging record first.
   *Fallback only, if the add-on cannot be bought:* skip the staging orange
   cloud. On staging run steps 2-4 and 6 to prove the deploy (then set the
   switch back to `false` and redeploy: switch on with grey records is the
   lockout state above), and the firewall script in plan mode only (never
   `--apply` while staging is grey: it would take staging offline). Then do
   production in a quiet hour with the rollback ready. Uploading your own
   certificate is not available on the free plan.
2. **Decided 2026-11-15: public storm feeds are a reviewed exception.** Owner
   decision: during storms Cloudflare may cache public, same-for-everyone
   weather feeds (alerts, satellite) for about a minute, and static assets
   longer; never anything signed-in, personal, or that changes data. The cache
   script's last rule, `grenmet-<env>-storm-feeds`, runs after the "never
   cache" rule and re-enables caching only for `GET` requests to:
   - `weather.<domain>`: `/api/alerts/rss`, `/api/alerts/geojson`,
     `/api/satellite/*` (feeds only; the `/alerts` HTML pages are never cached);
   - `api.<domain>`: `/api/cap/*` (the public CAP feeds; not the staff
     `/api/v1/cap/*`), `/api/v1/wxwatch/public/*` and the flight board
     `/api/v1/flights/board` (#3570: `s-maxage=120, stale-while-revalidate=300`).

   It is bypassed when the request carries a session cookie (`_session`,
   `payload-token`), an `Authorization` header (so a signed-in request
   never caches) or an `Origin` header (cross-origin browser calls get
   per-origin CORS headers that Cloudflare would otherwise share). The flight
   board is the one exception to the `Origin` bypass: MBIA's browser always
   sends it, so that path is cached per origin: Cloudflare's default cache key
   already includes the `Origin` header (a custom key cannot add it, and custom-key
   headers are Enterprise only), and the API answers `Vary: Origin` (tested in
   `tests/flights`). Edge time comes from the origin: eight
   seconds for warnings, a minute for pictures (the flight board 120 s), and anything without
   `Cache-Control`, every error and the signed attachment and warnings answers
   (`no-store`) are never stored. Every other `/api/` path and everything on
   `api.*` stays uncached. Details and the origin headers:
   [storm cache runbook](cloudflare-storm-cache.md).
3. **Bot Fight Mode stays off.** On the free plan it applies to the whole zone
   and would challenge machine clients: the weather collectors posting to
   `api.*`, Stripe and Resend webhooks, the deploy smoke test and uptime probes.

## Cloudflare zone settings (once, before any orange cloud)

They affect only proxied records, so changing them while everything is grey
changes nothing for visitors.

1. **SSL/TLS → Overview:** encryption mode **Full (strict)** (already set on
   2026-10-05 according to `docs/operations/domain-configuration.md`; confirm).
   Never Flexible: Traefik redirects HTTP to HTTPS, so Flexible loops forever.
2. **SSL/TLS → Edge Certificates → Always Use HTTPS: On** (live setting,
   checked 7 Dec 2026). Cloudflare does not redirect Let's Encrypt's
   `/.well-known/acme-challenge/` path: over plain HTTP that path reaches
   Traefik (404 for an unknown token), while any other path is redirected to
   HTTPS (301 from Cloudflare, or 308 from Traefik if the request reaches the
   droplet; both are healthy). The HTTP challenge therefore keeps renewing
   origin certificates. After any zone change, the check that matters is
   `curl -sI http://<host>/.well-known/acme-challenge/x`: 404 with no
   `Location` header. Minimum TLS version 1.2 stays. Leave
   Cloudflare's HSTS setting off: Traefik sends HSTS.
3. **Security → Bots:** Bot Fight Mode **Off** (decision 3 above).
4. **Browser Integrity Check: exempt the machine clients.** It is on by default
   on every plan and challenges requests whose `User-Agent` is missing or looks
   like a script, which is what the weather collectors, station sender, Stripe
   and Resend send.
   Keep it on for people, and switch it off only for exactly these paths: Rules → Configuration Rules → Create rule, name
   `GrenMet machine clients (no Browser Integrity Check)`, custom expression
   (production; on staging use `api.staging.barrels.gd`):
   ```txt
   (http.host eq "api.barrels.gd" and (
     http.request.uri.path eq "/api/v1/wxwatch/ingest"
     or starts_with(http.request.uri.path, "/api/v1/wxwatch/runs")
     or http.request.uri.path eq "/api/v1/wxwatch/derivations"
     or http.request.uri.path eq "/api/v1/organisations/public/push-agents/pairings"
     or http.request.uri.path eq "/api/v1/organisations/public/push-agents/heartbeats"
     or starts_with(http.request.uri.path, "/api/v1/eregister/public/station-readings/")
     or http.request.uri.path eq "/api/v1/webhooks/resend"
     or http.request.uri.path eq "/api/v1/billing/webhooks/stripe"
     or starts_with(http.request.uri.path, "/api/v1/payments/public/webhooks/")))
   ```
   then **Browser Integrity Check: Off**, Deploy. (The free plan allows 10
   configuration rules.) Each of these paths checks the caller itself: the
   wxwatch ingest, run and derivation routes require the worker's ingest token
   (`authenticate_worker`). Station sender requests require a pairing code or a
   device token. The three webhook routes reject a request
   without a valid provider signature (Resend's Svix signature, Stripe's
   `Stripe-Signature`, the payments provider's signature). Uptime probes and
   the deploy smoke test send ordinary page requests; if Security → Events
   shows one challenged, exempt that one health path the same way. If a machine client still gets a
   Cloudflare 403 or challenge page, Security → Events shows which feature
   stopped it; add its path here rather than turning the feature off for the
   zone.
5. **Speed / Caching:** no "Cache Everything" page rules; leave Rocket Loader and
   Auto Minify off (they rewrite pages and break the content security policy).

## Tokens and names you need (never commit them)

- **Origin secret**, one per environment: `openssl rand -hex 32`. Store it as the
  GitHub **environment secret** `CLOUDFLARE_ORIGIN_SECRET` (Settings →
  Environments → `staging` → Secrets; production gets a different value), and
  export the same value in your shell for `cloudflare-origin-header.py`. It
  must differ from every other deployment secret (`render-env.py` refuses
  otherwise, without printing it). Never write it to a file in the repository.
- **Cloudflare API token** for the cache-rule and origin-header scripts: My
  Profile → API Tokens → Create Token → Custom: permissions **Zone → Cache
  Rules → Edit** and **Zone → Transform Rules → Edit**, zone resources
  **Include → Specific zone → barrels.gd**. Cloudflare's docs also list Account
  Rulesets Edit and Account Filter Lists Edit; add them only if the script is
  refused. Export it in your shell as `CLOUDFLARE_API_TOKEN` and the zone ID
  (barrels.gd → Overview, right column) as `CLOUDFLARE_ZONE_ID`. Delete the token
  when finished.
- **Drift check** (read-only, daily): `cloudflare-drift.yml` runs `scripts/production/cloudflare-drift-check.py`, which lists hosts missing or extra per live rule. It needs a separate token with Zone Rulesets read only, as secrets `CLOUDFLARE_DRIFT_TOKEN` and `CLOUDFLARE_DRIFT_ZONE_ID` in the `cloudflare-drift` environment; without them it skips with a notice.
- **doctl** logged in (`doctl auth init`) with a DigitalOcean token that can
  write firewalls, and the firewall names from Networking → Firewalls (for
  example `core-staging`, `core-production`; see `docs/operations/host-hardening.md`
  Step 4). If the droplet has no Cloud Firewall yet, create it from that step
  first.
- The droplet's public address, for the origin tests only (DigitalOcean
  dashboard). Keep it in your shell, not in the repository.

## Order of work (staging first)

Set these in your shell for the checks:

```bash
DOMAIN=staging.barrels.gd            # production: DOMAIN=barrels.gd
ORIGIN_IP=<staging droplet public IPv4>   # never commit it
AUTH=(-H "CF-Access-Client-Id: <staging Access token id>" -H "CF-Access-Client-Secret: <its secret>")   # production: AUTH=()
```

1. **Advanced certificate, Active before any orange cloud.** Cloudflare →
   barrels.gd → SSL/TLS → Edge Certificates → **Order Advanced Certificate**
   (the first order asks you to subscribe to Advanced Certificate Manager,
   about US$10 a month). Hostnames, exactly these three: `barrels.gd`,
   `*.barrels.gd`, `*.staging.barrels.gd` (the zone apex must be on the
   certificate; a wildcard covers one level only, so `*.barrels.gd` does not
   cover `events.staging.barrels.gd`). Certificate authority: Let's Encrypt or
   Google Trust Services; validation method: TXT (Cloudflare adds the records
   itself because it hosts the zone's DNS); validity: the default, which
   renews automatically. Save, then wait on the Edge Certificates page until
   the certificate's status is **Active** (it passes Initializing, Pending
   Validation, Pending Issuance and Pending Deployment; usually minutes for a
   zone whose DNS is on Cloudflare). **Do not orange-cloud anything until it
   is Active.** Leave Universal SSL on; it keeps serving anything the advanced
   certificate does not cover.
2. **Range list current.** `python3 scripts/production/cloudflare_ranges.py --check`
   prints "matches". On drift run `--update`, commit through a PR and wait for it
   to reach the environment.
3. **Origin secret header (harmless while grey or while the switch is off).**
   Create the secret first (Tokens and names, above), then:
   ```bash
   export CLOUDFLARE_ORIGIN_SECRET=<the staging value>
   python3 scripts/production/cloudflare-origin-header.py --environment staging --print   # secret masked
   python3 scripts/production/cloudflare-origin-header.py --environment staging           # plan
   python3 scripts/production/cloudflare-origin-header.py --environment staging --apply
   ```
   This must be in place before the switch is on and any record is orange,
   or Traefik refuses every proxied request with 403. The rule covers every
   `<host>.$DOMAIN` plus any router alias in the env file's
   `*_EXTRA_HOSTS_RULE` values (for example ``API_EXTRA_HOSTS_RULE=" || Host(`api.weather.gd`)"``
   at the weather.gd cutover, `docs/archive/weather-gd-golive.md`) and in
   `CLOUDFLARE_EXTRA_HOSTS` (comma-separated). **When such an alias goes live**
   and its record is proxied, re-run this step; if the alias is in another
   Cloudflare zone (weather.gd), run it once more with that zone's
   `CLOUDFLARE_ZONE_ID`, or the gate refuses the alias with 403. The cache
   rules do not list aliases: an alias of `api.*` must also get its own
   "never cache" rule in that zone before it is proxied.

   **Re-apply this step whenever a new app host is added.** The rule lists
   hostnames; it is not a wildcard. A host added after the rule was last applied
   (the account app's `account.*` was) is not in it, so once the proxy gate is
   on every request to that host answers 403. After the release that adds the
   host, run the plan and then
   `python3 scripts/production/cloudflare-origin-header.py --environment <env> --apply`.
   Done for staging on 2026-11-14 (it picked up `account.staging.barrels.gd`);
   production has it too (`account.barrels.gd` answered 307 to its sign-in page
   on 1 Dec 2026, not the gate's 403). Before launch, a new host also joins the
   allowlist of the "Unbuilt and unknown hosts" redirect rule in both
   environments (`docs/deployment.md`, "Unbuilt and unknown hosts").
4. **Cache rules (harmless while grey).**
   ```bash
   python3 scripts/production/cloudflare-cache-rules.py --environment staging --print   # read the rules
   python3 scripts/production/cloudflare-cache-rules.py --environment staging           # plan
   python3 scripts/production/cloudflare-cache-rules.py --environment staging --apply
   ```
   Run it again: it must say "No change". The static rule caches only what the
   origin explicitly marks cacheable (edge and browser TTL "use cache-control
   header if present, bypass cache if not"): Next.js marks `/_next/static/`
   files `public, max-age=31536000, immutable`; anything without a
   `Cache-Control` header is never stored, even with a static extension. The
   storm rule (decision 2) works the same way for its public feeds, which send
   `max-age=8` or `max-age=60`.
5. **The day before: shorten the time to live.** DNS → each grey record for the
   droplet (the wildcard and any explicit records) → TTL **1 min**. Then, after
   the orange cloud, visitors whose resolvers remembered the droplet's address
   move to Cloudflare within a minute, not five. (Proxied records always use
   Cloudflare's own setting, about 5 minutes; that is why rollback takes longer.)

**Steps 6 and 7 are one sitting, at a quiet hour** (production: early morning
Grenada time). Have the Cloudflare DNS page open on the records before you
start; the lockout window above runs from the moment Traefik restarts with the
switch on until the last record is orange.

6. **Switch on.** Confirm the `CLOUDFLARE_ORIGIN_SECRET` environment secret
   exists (the deploy stops without it, before anything changes), then GitHub →
   Settings → Environments → `staging` → Variables → add
   `CLOUDFLARE_PROXY_ENABLED` = `true`. Redeploy staging (Actions → Deploy → Run
   workflow from the `staging` branch, environment `staging`, `image_tag=sha-<commit>` of
   the branch head).
   Watch for Traefik to restart with the new settings:
   ```bash
   P=grenmet-staging   # production: P=grenmet
   docker events --filter "container=$P-proxy-1" --filter event=start   # waits; Ctrl-C after the start line
   ```
   **Go straight to step 7 when it starts**, then come back to confirm:
   ```bash
   P=grenmet-staging   # production: P=grenmet
   docker inspect "$P-proxy-1" --format '{{join .Args "\n"}}' | grep -E 'forwardedHeaders|challenge'
   # --entrypoints.websecure.forwardedHeaders.trustedIPs=103.21.244.0/22,...
   # --certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web
   docker inspect "$P-proxy-1" --format '{{index .Config.Labels "traefik.http.routers.origin-gate-staging.rule"}}' | cut -c1-60
   # (ClientIP(`103.21.244.0/22`) || ...   (production label: origin-gate.rule)
   for c in api web-events web-gms web-bookings; do
     docker inspect "$P-$c-1" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep VISITOR_IP_PROXY_HOPS
   done   # each: VISITOR_IP_PROXY_HOPS=2
   ```
7. **Orange cloud, within a minute of step 6** (Cloudflare → barrels.gd → DNS →
   Records; edit each record, toggle **Proxy status** to Proxied, Save). Only
   records that point at the staging droplet:
   1. `*.staging` first (the wildcard: one click covers every staging hostname
      without its own record, so most of the window closes here);
   2. then any explicit A/AAAA records for staging hostnames on the droplet,
      quickly, in this order: `weather`, `cap`, `gmsdash`, `events`,
      `bookings`, `signal`, `mbia`, `docs`, then `auth`, `admin`, `gms`,
      `cms`, `api`, `adminer`.
   Only after the last click, check each host: `curl -sI "${AUTH[@]}" https://<host>.$DOMAIN/ | grep -iE '^(server|cf-ray)'`
   shows `server: cloudflare`, and the browser-facing certificate is the
   advanced one:
   `openssl s_client -connect <host>.$DOMAIN:443 -servername <host>.$DOMAIN </dev/null 2>/dev/null | openssl x509 -noout -ext subjectAltName`
   lists `*.staging.barrels.gd`. A certificate error in the browser means the
   advanced certificate is not Active yet: grey the record and wait. A 525/526
   error means the origin certificate is wrong; follow the rollback, which keeps
   the same one-sitting order.
8. **Verify** every acceptance item below. On staging, test 3 has three parts
   and all are required before production: the forged chain sent straight to
   the droplet, the runtime check that requests through Cloudflare with the
   secret answer 200 (Traefik routes before it strips the header), and the
   header rule removed for a minute giving 403.
9. **Origin firewall** (only once *every* droplet hostname is orange: a grey one
   stops working the moment this applies).
   ```bash
   python3 scripts/production/cloudflare-origin-firewall.py --firewall core-staging           # plan: read it
   python3 scripts/production/cloudflare-origin-firewall.py --firewall core-staging --apply
   ```
   It changes only the inbound TCP 80 and 443 rules (adds the Cloudflare rules,
   then removes the "everyone" rules, so the ports never close), keeps SSH, the
   private 5432 rule, ICMP and all outbound rules, and re-reads the firewall to
   confirm. Then run the direct-origin test below.
10. **Certificate renewal check** within a day: `docker logs "$P-proxy-1" 2>&1 | grep -i acme`
   shows no errors. To force one, the owner can watch the next renewal (Traefik
   renews 30 days before expiry); certificates stay valid meanwhile.
11. **Soak** for at least two days of normal staging use, then repeat steps 2-10
   for production (the advanced certificate from step 1 already covers
   `barrels.gd` and `*.barrels.gd`) (`--environment production`, firewall `core-production`,
   GitHub environment `production`, records `*` and the explicit production
   hostnames on the production droplet). Production's switch reaches the droplet
   with the next production release, or a manual Deploy run of the current
   release tag.

## Verify each acceptance item (#859)

### 1. Rate limits key on each visitor, from two networks

Direct to the API (`POST /api/v1/auth/token` allows 10 a minute per address).
From network A (for example home Wi-Fi):

```bash
for i in $(seq 1 12); do
  curl -s -o /dev/null -w '%{http_code}\n' -X POST "https://api.$DOMAIN/api/v1/auth/token" \
    --data 'username=ratelimit-probe@example.invalid&password=wrong'
done
# 400 or 401 ten times, then 429
```

Within the same minute, from network B (a phone hotspot, a second machine):
the same `curl` once answers 400/401, **not** 429. If network B gets 429, every
visitor shares one bucket: check `VISITOR_IP_PROXY_HOPS` on the API container
and that the record is orange.

Through a web host that forwards the visitor (weather alert sign-up, 5 a minute;
staging only sends mail to `barrels.gd` addresses):

```bash
for i in $(seq 1 7); do
  curl -s -o /dev/null -w '%{http_code}\n' "${AUTH[@]}" -X POST "https://weather.$DOMAIN/api/alerts/subscribe" \
    -H 'Content-Type: application/json' --data '{"email":"<you>@barrels.gd"}'
done
# 200s, then 429; network B at the same time still gets 200
```

### 2. A forged `X-Forwarded-For` changes nothing

While network A is limited (429), repeat one request from network A with forged
headers:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST "https://api.$DOMAIN/api/v1/auth/token" \
  -H 'X-Forwarded-For: 198.51.100.77' -H 'X-Real-IP: 198.51.100.77' \
  -H 'X-Visitor-IP: 198.51.100.77' --data 'username=ratelimit-probe@example.invalid&password=wrong'
# still 429
```

Cloudflare appends the real address after the forged one and the API reads the
entry Cloudflare wrote, so the forged value is ignored. `X-Visitor-IP` without
the shared web-host secret is ignored as before.

### 3. A path that avoids our zone cannot pick its bucket

Two ways round our zone, both checked on staging before the firewall step.

**Straight to the droplet with a forged chain** (after step 8, before step 9,
while network A is still limited from test 1):

```bash
curl -s -o /dev/null -w '%{http_code}\n' --resolve "api.$DOMAIN:443:$ORIGIN_IP" \
  -X POST "https://api.$DOMAIN/api/v1/auth/token" \
  -H 'X-Forwarded-For: 198.51.100.77, 198.51.100.78' \
  --data 'username=ratelimit-probe@example.invalid&password=wrong'
# still 429: the connection is not from Cloudflare, so Traefik drops the
# forged X-Forwarded-For and the API keys on network A's real address
```

**Through Cloudflare with the secret, at runtime.** Traefik must look for the
header when it picks a router and only then remove it (the remove step runs on
the entrypoint, after routing). If the order were wrong, every proxied request
would be refused. With the header rule in place:

```bash
for host in events weather api; do
  curl -s -o /dev/null -w "$host %{http_code}\n" "${AUTH[@]}" "https://$host.$DOMAIN/"
done   # events 200, weather 200, api 404 or 200 (no 403 anywhere)
curl -s "${AUTH[@]}" -H 'X-Barrels-Origin: guessed-by-a-visitor' -o /dev/null -w '%{http_code}\n' "https://events.$DOMAIN/"
# 200: Cloudflare overwrites whatever a visitor sends with the real secret
docker logs --since 5m "$P-proxy-1" 2>&1 | grep -c X-Barrels-Origin   # 0: never logged
```

That the header never reaches an app is covered by the repository's container
check (Traefik with the same labels, header absent at the backend) and by the
strip middleware being on every websecure request.

**From Cloudflare's addresses without our zone's secret** (what another
Cloudflare customer's Worker would look like): take the origin header rule off
for a minute and every proxied request must be refused by the origin gate.

```bash
python3 scripts/production/cloudflare-origin-header.py --environment staging --remove --apply
sleep 30   # rule changes reach Cloudflare's edge within seconds
curl -s -o /dev/null -w '%{http_code}\n' "${AUTH[@]}" -H 'X-Forwarded-For: 198.51.100.77' "https://events.$DOMAIN/"
# 403 (from the droplet; cf-ray present, server: cloudflare)
python3 scripts/production/cloudflare-origin-header.py --environment staging --apply
curl -s -o /dev/null -w '%{http_code}\n' "${AUTH[@]}" "https://events.$DOMAIN/"   # 200 again
```

Staging only: this takes every staging host down for that minute. On
production, rely on the staging result and on `docker inspect` showing the gate
rule (step 6).

### 4. The droplet refuses direct HTTPS from outside Cloudflare

After step 9, from your laptop:

```bash
curl -sk --connect-timeout 8 -o /dev/null -w '%{http_code}\n' \
  --resolve "events.$DOMAIN:443:$ORIGIN_IP" "https://events.$DOMAIN/"   # 000 (timed out)
nc -vz -w 5 "$ORIGIN_IP" 443    # times out
nc -vz -w 5 "$ORIGIN_IP" 80     # times out
nc -vz -w 5 "$ORIGIN_IP" 22     # still succeeds from your SSH address
curl -sI "${AUTH[@]}" "https://events.$DOMAIN/" | head -1   # still answers through Cloudflare
```

### 5. Signed-in pages and API responses are never cached

```bash
for url in "https://api.$DOMAIN/api/v1/utils/health-check/" "https://auth.$DOMAIN/" \
           "https://admin.$DOMAIN/" "https://gms.$DOMAIN/" "https://cms.$DOMAIN/admin" \
           "https://events.$DOMAIN/" "https://weather.$DOMAIN/"; do
  printf '%s  ' "$url"
  curl -s -o /dev/null -D - "${AUTH[@]}" "$url" | grep -i '^cf-cache-status' || echo '(none)'
done
# every line: BYPASS or DYNAMIC, never HIT
```

The only API paths that may show `HIT` are the public storm feeds (decision 2),
and never with a cookie or `Authorization` header (production only):

```bash
curl -s -o /dev/null -D - "https://api.$DOMAIN/api/cap/rss.xml" | grep -i 'cf-cache-status\|cache-control'   # MISS, then HIT within 8 s; max-age=8
curl -s -o /dev/null -D - -H 'Cookie: gms_session=probe' "https://api.$DOMAIN/api/cap/rss.xml" | grep -i cf-cache-status   # BYPASS or DYNAMIC
curl -sI "https://api.$DOMAIN/api/v1/cap/alerts" | grep -i cf-cache-status   # DYNAMIC or BYPASS (staff route)
```

Static assets (check on production; staging sits behind Cloudflare Access, so a
cache result there may not match production):

```bash
asset=$(curl -s "https://events.$DOMAIN/" | grep -oE '/_next/static/[^"]+\.js' | head -n 1)
curl -sI "https://events.$DOMAIN$asset" | grep -i cf-cache-status   # MISS, then on a second run HIT
curl -sI -H 'Cookie: events_session=probe' "https://events.$DOMAIN$asset" | grep -i cf-cache-status   # BYPASS
```

Signed in, in a browser: developer tools → Network → the page document → response
header `cf-cache-status` is `DYNAMIC` or `BYPASS`.

### 6. No user-facing request runs past Cloudflare's timeout

See the inventory below. During the soak, Cloudflare → Analytics → look for any
**524** responses; there should be none.

## Rollback

**Staging must not be opened without a gate.** Staging has no password layer: the
Cloudflare Access gate over `*.staging.barrels.gd` is its only protection, and it
is reached only through Cloudflare. With the origin gate off, or the firewall
restored open (`--restore-open`, which the script refuses on a staging
firewall without `--i-understand-staging-is-ungated`), a request to the droplet can skip Access (for
example another account's Worker sending `Host: hr.staging.barrels.gd`).
`render-env.py` therefore refuses to render staging unless
`CLOUDFLARE_PROXY_ENABLED` is `true`, so the switch-off step below does not apply
to staging. To roll staging back, put a gate in front first (Access, or a
temporary Traefik basic-auth middleware), never open it bare. The steps below are
for production.

The same one-sitting rule as the way in: the lockout window runs from the first
change to the last, so do steps 1 to 3 back to back.

1. **Firewall first** (otherwise a grey record cannot be reached):
   ```bash
   python3 scripts/production/cloudflare-origin-firewall.py --firewall core-production --restore-open --apply
   ```
   Or in the dashboard: Networking → Firewalls → the firewall → Rules → set 80 and
   443 sources back to All IPv4 and All IPv6.
2. **Switch off and grey together.** Set `CLOUDFLARE_PROXY_ENABLED` to `false`
   (or delete it) on the GitHub environment and start the Deploy workflow; watch
   `docker events --filter "container=$P-proxy-1" --filter event=start` and, as
   soon as Traefik starts, grey every droplet record (DNS → each record → Proxy
   status → DNS only), the wildcard first. Visitors move within about 5 minutes
   (the proxied records' time to live), so part of the window cannot be avoided.
   **If Cloudflare itself is failing**, grey first and start the switch-off
   deploy immediately after.
3. **Check:** `curl -sI https://events.$DOMAIN/ | grep -i '^server'` no longer
   says cloudflare, and step 6's `docker inspect` shows
   `forwardedHeaders.insecure=false` and the origin gate rule
   `ClientIP(`255.255.255.255/32`)`.
4. **Cache rules and the origin header rule** (optional, any time after step 2;
   they do nothing while grey, and removing the header rule while the switch is
   on and records are orange would make every request 403):
   `python3 scripts/production/cloudflare-origin-header.py --environment production --remove --apply`,
   `python3 scripts/production/cloudflare-cache-rules.py --environment production --remove --apply`.
5. **Always Use HTTPS** can stay on: it does nothing for grey records, and
   the TLS challenge is back once the switch is off.
6. Keep the advanced certificate and its subscription unless the proxy is
   abandoned for good; cancel only after every production record is grey.

## Requests longer than Cloudflare's timeout (inventory)

Cloudflare's free plan returns **524** when the origin sends nothing for a while:
#859 budgets 100 seconds; Cloudflare's current documentation lists a 125-second
proxy read timeout and a 30-second limit for writing the request to the origin
([connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)).
The free plan also caps request bodies at 100 MB.

The origin already cuts every request shorter than either: Traefik's `websecure`
entrypoint allows 60 seconds to read a request and 120 seconds to write the whole
response (`docker-compose.deploy.yml`). Most server-side calls from the web hosts
give up after at most 30 seconds (`AbortSignal.timeout`), but the catch-all
`/api/[...path]` proxies of the account and gaa-admin apps set no timeout of
their own and wait for Traefik. Outbound calls inside an API request use a
15-second limit per read, not in total: a server that sends a byte at a time can
take longer. CAP imports from a URL and the bookings calendar refresh have a
total deadline (30 seconds with the host lookup, and 20 seconds), and object
storage calls stop after 5 seconds to connect, 20 seconds without data and 3
attempts in all; a slow but steady transfer is not cut (#3045). There are no
WebSockets and no server-sent event streams in the codebase.

| Kind | Where | Expected time | How it is handled |
| --- | --- | --- | --- |
| PDF downloads and previews (WeasyPrint, in the request) | `wxproducts` product PDFs and previews, HR attendance week, daily status, absentee, leave, shift swap, parking, signed documents, billing invoices, CAP alert PDF | seconds | Synchronous; well under 100 s. If a large report ever nears 60 s, move it to the worker (ARQ) and email or poll the result. |
| CSV exports | `GET /events/manage/{id}/settlement.csv`, `GET /payments/admin/reconciliation.csv` | under a few seconds | Filtered and paged in SQL; staff only, never cached (staff host or `/api/` path rules). |
| Imports and bulk writes | HR roster `import-csv`, `import-grid`, `assignments/bulk`; baseline staff balances import; CAP alert import | seconds | Small files, synchronous. |
| Uploads | HR documents (25 MiB limit; Traefik body limit 30 MiB), CMS media | depends on the visitor's link | Cloudflare receives the whole body first, then sends it to the droplet quickly, which helps against Traefik's 60-second read limit. Event images go straight to object storage (presigned upload), not through Cloudflare. |
| File and image streams | `GET /storage/assets/{id}`, wxwatch archive assets, the Events scans export | first byte quickly | The API streams them, the general `edge-api` chain's buffering middleware would hold a whole response before sending it, so the scans export has its own Traefik router (`grenmet-api-stream`, GET on exactly `/api/v1/ticketing/org/events/{id}/scans/export`) with the same middlewares minus buffering (#3045). It streams, so rows reach Cloudflare as they are produced; the stream is still cut at 120 s by the entrypoint write timeout (Go applies it to the whole response) and by Cloudflare after 100 s of silence, so an event whose download takes that long uses the background export (#3061): `POST /api/v1/ticketing/org/events/{id}/scans/exports` queues a worker job (`build_scan_exports`) that builds the same CSV into object storage, and `GET .../scans/exports/{export_id}` returns a presigned link that works for five minutes (the file is deleted after an hour). Both are short requests on the main API router. |
| Publishing and sending | CAP publish, eRegister publish (WIS2, email), notifications | under a second in the request | Side effects are queued to the worker, not done in the request. |
| Next.js pages | every web host | seconds | Streamed; server-side API calls time out at 5-30 seconds, except the account and gaa-admin `/api/[...path]` proxies, which have no timeout of their own. |
| Machine clients | weather collectors (`POST /wxwatch/ingest`), station sender (pairings, heartbeats and station readings), Stripe and Resend webhooks, uptime probes, deploy smoke test | seconds | Not user-facing. Keep Bot Fight Mode off and exempt their paths from Browser Integrity Check (zone settings, step 4) so they are not challenged. |

None is user-facing and long-running. Long work belongs in the worker.

## Dashboard-only rules

These Redirect Rules were made in the Cloudflare dashboard (zone `barrels.gd`,
Rules → Redirect Rules). Since #2941 `cloudflare-redirect-rules.py` writes them
from the repository (see "Redirect rules, /sw.js and the flight board as code"
below); until its first `--apply` this is their record as live on 11 Dec 2026.
The cache and origin-header scripts never touch them. Evaluation order matters: the rules run in the
order below.

1. **`babydoll.barrels.gd` → `babydollbeautybar.com`.** A redirect of the
   Barrels address of the Babydoll site to the client's own domain, 301, keeping
   the path and query (`/x?y=1` goes to `https://babydollbeautybar.com/x?y=1`). Details:
   [deployment.md](../deployment.md#canonical-app-domains).
2. **Redirect from WWW to root [Template].** `www.barrels.gd` to `https://barrels.gd/`
   with a 301, from the dashboard's template. Details:
   [deployment.md](../deployment.md#wwwbarrelsgd-redirect).
3. **Unbuilt and unknown hosts to the Barrels homepage** (order 3, after the `www`
   rule). Expression:

   ```text
   (ends_with(http.host, ".barrels.gd")
    and not starts_with(http.request.uri.path, "/.well-known/")
    and not http.host in {…})
   ```

   `{…}` is the host allowlist. The repository lists 69 hosts (30 Dec 2026),
   and the live rule admits all of them. Both are in [deployment.md](../deployment.md#unbuilt-and-unknown-hosts).
   Action: static redirect, **302**, to `https://barrels.gd/`, query string not
   preserved. Changed 11 Dec 2026: allows `janitor.staging.barrels.gd`, no longer
   lists `status.barrels.gd` or `status.staging.barrels.gd` (#3054).
   `janitor.barrels.gd` joined on 15 Dec 2026.

## Known limits and follow-ups

- **Cloudflare's addresses are shared by every Cloudflare customer.** The
  firewall and `trustedIPs` admit all of them, so the origin gate (step 3 and
  the `origin-gate` router) is what keeps another customer's Worker from
  connecting to the droplet and choosing its own `X-Forwarded-For`. It is
  **required before production**: never run production with the switch on and
  no origin header rule. The secret is a shared header value: if it leaks
  (dashboard, container labels, a Cloudflare account member), rotate it:
  set the new value as `CLOUDFLARE_ORIGIN_SECRET` and the old one as
  `CLOUDFLARE_ORIGIN_SECRET_PREVIOUS`, redeploy, run the origin-header script
  with the new value, then delete `_PREVIOUS` and redeploy again. A stronger,
  certificate-based option is **Authenticated Origin Pulls** with a certificate
  for this zone only (free; Traefik then requires Cloudflare's client
  certificate); it is a separate reviewed change. Treat the droplets' addresses
  as already known: they were public in DNS until now.
- **The origin header rule is a list of hosts, not a wildcard.** A new app host
  gets 403 behind the gate until the origin-header script is re-applied for that
  environment (step 3). Staging was re-applied on 2026-11-14 for the account app,
  and production answers for it too (checked 1 Dec 2026).
- **Traefik's access logs show Cloudflare's address.** Their `ClientAddr` is the
  connecting peer, which becomes a Cloudflare edge; use `cf-ray` and the API's
  own records to trace a visitor. Sign-in sessions record the visitor, not the
  edge: `src/auth` takes the address from `src/rate_limit.py` `request_ip()`
  (the same hop rule as the rate limits, unmasked), and a test fails if
  `request.client.host` is read there again.
- **The range list changes occasionally.** Run `cloudflare_ranges.py --check`
  every quarter (and before each production release that touches the edge). A
  new Cloudflare range missing from the list means visitors through that range
  are refused by the firewall and pooled by Traefik until the list is updated
  and the firewall script re-run.
- **Staging sits behind Cloudflare Access**, so a staging request needs the
  service-token headers and may not cache like production; show cache hits on
  production.

## Redirect rules, /sw.js and the flight board as code (#2941)

- **Redirect Rules** (babydoll, www to the apex, unbuilt and unknown hosts) are now
  written by `scripts/production/cloudflare-redirect-rules.py`. It adopts the
  dashboard-made rules of the same description (or a babydoll redirect) in place,
  keeps every other rule where it is, and is idempotent. The unknown-hosts allowlist
  is generated: the Traefik routers in `cloudflare_rulesets.py` plus
  `scripts/production/cloudflare-hosts.json` (69 hosts on 30 Dec 2026, janitor, games, gaa, babydoll, hr, ops, learn and park on
  both). Add a
  launching host to one of those two places. Until `--apply` may run (Owner run, step 1), also
  add it to the live rule by hand. A listed host may not exist yet: before `--apply`, every host it
  would add needs its Cloudflare project and domain.
- Run `node scripts/integrations/host-coverage.mjs` to check both repository
  edge allowlists offline. Each hostname needs a service catalogue entry with
  an operational owner and a runbook, or a recorded exception in
  `scripts/integrations/host-coverage.json`. The command exits with an error
  when coverage is missing or an exception has expired.
- **Plan without a token:** `--live-file <file>` (a saved copy of that phase's
  rules, kept outside the checkout) prints what would change and can never write; without it the plan reads the
  zone with GET only. Writing needs `--apply` and is the owner's re-run.
- **Cache rules** gained `grenmet-<env>-service-worker` (`/sw.js` on the phone-app
  hosts is never cached) and the flight board `/api/v1/flights/board` on the API
  host joined the signed-out, origin-decides storm exception (#3570 sends
  `s-maxage=120, stale-while-revalidate=300`). Both environments now use all 10 of the
  free plan's cache rules: remove a dashboard `/sw.js` rule before applying.
- The expressions above were read from this document, not the live zone. The first
  plan against a saved copy of the live rules shows every field that differs; review
  it before `--apply`.
- **After applying to production, check the flight board per origin** (read-only).
  Cloudflare's default cache key includes the client `Origin` header (see
  "Default cache key" in Cloudflare's Cache documentation), so the board is stored once
  per origin. The query string is part of the key (the rule keeps `airport`), so use a
  fresh `?cfcheck=<unix time>` for every run, or an earlier answer is served from cache:
  1. Disallowed origin first: `curl -sD- -o/dev/null -H "Origin: https://evil.example" "https://api.barrels.gd/api/v1/flights/board?cfcheck=$T"`
     (twice). No `Access-Control-Allow-Origin` (ACAO) in either answer.
  2. MBIA's allowed origin (`https://mbia.barrels.gd`), same `$T`, twice: its own ACAO
     (`https://mbia.barrels.gd`), never the disallowed one's answer, and
     `cf-cache-status: MISS` then `HIT`.
  3. A second allowed origin, same `$T`: its own ACAO, not MBIA's.
  **If any step fails, roll back at once:** first re-apply the previous rules file
  (the script from the commit before this change, `--environment production --apply`).
  `python3 scripts/production/cloudflare-cache-rules.py --environment production --remove --apply`
  also works but drops all five managed rules, so the default PDF and spreadsheet
  caching returns until the rules are applied again.

## Live zone against the repository: state and owner re-run (#2941)

State as of 15 Dec 2026. The owner read the live Cache Rules on 15 Dec 2026: 10 active, equal
to the scripts. Order 1 to 10: staging default-no-cache, static-assets, `/sw.js`
(phone-app hosts, including janitor and scan), never-cache-private, storm-feeds; then the same
five for production. `account.staging.barrels.gd` is in rules 1 and 4. The old dashboard Cache
Rule 8 is gone. No cache re-run is needed.

| Live item | Managed by | State |
| --- | --- | --- |
| Cache rules `grenmet-<env>-*` | `cloudflare-cache-rules.py` | Match the scripts (15 Dec 2026), `account` pinned by a test. |
| Redirect Rules: babydoll, www to the apex, unbuilt and unknown hosts (order in "Dashboard-only rules") | `cloudflare-redirect-rules.py` | The live rule equals the repository list (checked 30 Dec 2026; hosts were added one at a time by hand). Allowlist hosts are in `cloudflare-hosts.json` (janitor production: #3301). |
| Pages build watch paths (`barrels`, `elections`, `babydoll`, `commit`) | Nothing: Pages project settings | Dashboard only. Include path per project: its own app folder plus `packages/ui/**`, `packages/api-client/**`, `packages/tsconfig/**`, `pnpm-lock.yaml`, `package.json`, `pnpm-workspace.yaml` (`docs`, `signal` and `mbia` have their own list in [pages-cutover.md](pages-cutover.md#pages-projects)); live value was `*` on 7 Dec. |
| Pages preview links (`*.pages.dev`) | Nothing: Pages project settings | Open decision: restrict with Cloudflare Access, or set preview branches to None. Production unaffected. |

Owner run (token: Redirect Rules edit on `barrels.gd`, deleted after use), after #4056 is on dev:

1. `python3 scripts/production/cloudflare-redirect-rules.py` (zone-wide, no environment flag): read the plan. Use `--apply` only when every host the plan adds has its project and domain, or its visitors get an error instead of the homepage, and only from a commit whose list holds every live host, or it closes the missing ones. Until then add a single host to the live rule by hand.
2. Check the redirect order: babydoll, www, unknown hosts.
3. Pages settings above are set by hand in each project.
