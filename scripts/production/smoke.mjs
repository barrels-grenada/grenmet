const anchorHref = /<a\b[^>]*\bhref=["']([^"']+)["']/gu;
const validState = /^[A-Za-z0-9_-]{32}$/u;
const validDomain = /^[a-z0-9.-]+$/u;
const renderError =
  /NEXT_HTTP_ERROR_FALLBACK|Application error:|An error occurred in the Server Components render|"digest"\s*:|\\"digest\\"\s*:/u;

export function validPage(response, body, expected) {
  return response.ok && body.includes(expected) && !renderError.test(body);
}

export async function check(url, expected, fetcher = fetch) {
  const response = await fetcher(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (!validPage(response, body, expected))
    throw new Error(
      `Functional smoke failed: ${new URL(url).hostname}${new URL(url).pathname} (HTTP ${response.status}; expected ${expected}; got ${excerpt(body)})`
    );
}

/** A short single-line start of a response body, to tell a proxy's 503 from the app's. */
export function excerpt(body, limit = 120) {
  const line = body.replace(/\s+/gu, " ").trim();
  if (!line) return "an empty body";
  return JSON.stringify(
    line.length > limit ? `${line.slice(0, limit)}…` : line
  );
}

export async function checkCmsSignIn(domain, fetcher = fetch) {
  const response = await fetcher(`https://cms.${domain}/signin`, {
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  const expected = new URL(
    `https://cms.${domain}/auth/start?returnTo=%2Fadmin`
  );
  const links = [...body.matchAll(anchorHref)];
  const hasDestination = links.some((match) => {
    try {
      const url = new URL(match[1].replaceAll("&amp;", "&"), expected.origin);
      return (
        url.origin === expected.origin &&
        url.pathname === expected.pathname &&
        url.searchParams.get("returnTo") ===
          expected.searchParams.get("returnTo")
      );
    } catch {
      return false;
    }
  });
  if (!(validPage(response, body, "<a") && hasDestination))
    throw new Error(`CMS sign-in destination failed for cms.${domain}`);

  // ADR-0017: the CMS start route creates state before handing off to auth.
  // Inspect the redirect before following it so build defaults or a wrong
  // environment cannot pass merely because their sign-in page renders.
  const handoff = await fetcher(expected.href, {
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const location = handoff.headers.get("location");
  const target = location && URL.canParse(location) ? new URL(location) : null;
  if (
    !([302, 303, 307, 308].includes(handoff.status) && target) ||
    target.origin !== `https://auth.${domain}` ||
    target.pathname !== "/continue" ||
    target.searchParams.get("app") !== "cms" ||
    !validState.test(target.searchParams.get("state") ?? "")
  )
    throw new Error(`CMS sign-in destination failed for cms.${domain}`);
  await check(target.href, "<form", fetcher);
}

// The first request to a new host triggers certificate issuance, so the first
// deploy of gms.* may need a few seconds. Retries only apply where asked for.
async function checkWithRetry(url, expected, fetcher, attempts) {
  const delay = Number(process.env.SMOKE_RETRY_DELAY_MS ?? 15_000);
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await check(url, expected, fetcher);
    } catch (error) {
      if (attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A freshly started Next app can take over 20 s to answer its first request
// (staging deploy 2026-11-01). One unmeasured GET per host, with a generous
// timeout, absorbs that cold start. Its outcome is ignored on purpose: the
// checks that follow decide pass or fail.
export async function warmUp(domain, fetcher = fetch) {
  const hosts = [
    "api",
    "gms",
    "cms",
    "auth",
    "docs",
    "weather",
    "signal",
    "mbia",
    "events",
  ];
  await Promise.all(
    hosts.map(async (host) => {
      try {
        const response = await fetcher(`https://${host}.${domain}/`, {
          redirect: "follow",
          signal: AbortSignal.timeout(60_000),
        });
        await response.text();
      } catch {
        // Intentionally ignored; see above.
      }
    })
  );
}

// One retry per check so a single slow or dropped request does not fail a
// release that is healthy. The second failure is thrown unchanged.
async function once(run) {
  try {
    return await run();
  } catch {
    await sleep(Number(process.env.SMOKE_RETRY_DELAY_MS ?? 15_000));
    return run();
  }
}

export async function checkDeployment(domain, fetcher = fetch) {
  if (!(domain && validDomain.test(domain)))
    throw new Error("A valid base domain is required");
  await warmUp(domain, fetcher);
  // The public homepage feed GMS reads. Empty published content is valid.
  await once(() =>
    check(`https://cms.${domain}/api/public/home`, '"deskUpdates":', fetcher)
  );
  for (const [host, path, marker] of [
    ["api", "/api/v1/utils/ready/", '"ready"'],
    ["api", "/api/cap/latest-active", '"data":'],
    // The GMS/GAA portal (hostname gms.*; the public weather site is weather.*).
    ["gms", "/api/public/products", '"products":'],
    ["gms", "/api/ready", '"ready"'],
    ["cms", "/api/ready", '"ready"'],
    ["auth", "/", "<form"],
  ])
    await checkWithRetry(
      `https://${host}.${domain}${path}`,
      marker,
      fetcher,
      host === "gms" ? 4 : 2
    );
  for (const host of ["docs", "weather", "signal", "mbia", "events"])
    await checkWithRetry(`https://${host}.${domain}/`, "<main", fetcher, 2);
  await once(() => checkCmsSignIn(domain, fetcher));
}

// Staging web hosts sit behind Traefik basic auth. With `user:password` set, it is
// sent to web hosts of this domain only: never to the API (which has no gate) or
// any other origin.
export function withEdgeCredentials(fetcher, domain, credentials) {
  if (!credentials) return fetcher;
  const authorization = `Basic ${Buffer.from(credentials).toString("base64")}`;
  return (url, init = {}) => {
    const { hostname } = new URL(url);
    if (!hostname.endsWith(`.${domain}`) || hostname === `api.${domain}`)
      return fetcher(url, init);
    const headers = new Headers(init.headers);
    headers.set("authorization", authorization);
    return fetcher(url, { ...init, headers });
  };
}

// Every staging host sits behind one Cloudflare Access gate. With a service token
// set, its two headers go on requests to https hosts that are exactly <domain> or
// end in .<domain> (no port; never production, a look-alike host or any other
// origin). Redirects are followed by hand: Node would resend custom headers to
// any redirect target, so a hop inside the domain carries the token again and
// a hop anywhere else is returned to the caller as the 3xx it is.
const MAX_ACCESS_REDIRECTS = 5;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export function onStagingHost(url, domain) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const bare = domain.toLowerCase();
  return (
    parsed.protocol === "https:" &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === "" &&
    (parsed.hostname === bare || parsed.hostname.endsWith(`.${bare}`))
  );
}

const STAGING_ACCESS_DOMAIN = "staging.barrels.gd";

export function withAccessToken(fetcher, domain, clientId, clientSecret) {
  if (!(clientId && clientSecret)) return fetcher;
  // Production safety does not rest on the workflow guard alone: a domain that
  // is not the staging domain or a subdomain of it gets no token at all.
  if (!onStagingHost(`https://${domain}/`, STAGING_ACCESS_DOMAIN))
    return fetcher;
  const send = async (url, init, hops) => {
    if (!onStagingHost(url, domain)) return fetcher(url, init);
    const headers = new Headers(init.headers);
    headers.set("CF-Access-Client-Id", clientId);
    headers.set("CF-Access-Client-Secret", clientSecret);
    const response = await fetcher(url, {
      ...init,
      headers,
      redirect: "manual",
    });
    const location = response.headers.get("location");
    if (
      init.redirect === "manual" ||
      !location ||
      !REDIRECT_CODES.has(response.status) ||
      hops >= MAX_ACCESS_REDIRECTS
    )
      return response;
    const next = new URL(location, url).href;
    if (!onStagingHost(next, domain)) return response;
    const method =
      response.status === 307 || response.status === 308 ? init.method : "GET";
    return send(
      next,
      { ...init, method, body: method === "GET" ? undefined : init.body },
      hops + 1
    );
  };
  return (url, init = {}) => send(url, init, 0);
}

if (import.meta.main) {
  const domain = process.argv[2];
  await checkDeployment(
    domain,
    withAccessToken(
      withEdgeCredentials(fetch, domain, process.env.STAGING_PROBE_CREDENTIALS),
      domain,
      process.env.CF_ACCESS_CLIENT_ID,
      process.env.CF_ACCESS_CLIENT_SECRET
    )
  );
  console.log("External functional smoke passed");
}
