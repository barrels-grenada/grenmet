/**
 * Content-Security-Policy builder for the Next.js apps. An app sends the
 * Report-Only header, and an app in `ENFORCED_APPS` also enforces the policy.
 * A nonce app with no error reporting (no DSN) sends only the enforcing header.
 *
 * Traefik already sends HSTS, nosniff, X-Frame-Options and Referrer-Policy on
 * every Docker-hosted host; Worker-hosted apps send them from `security-headers.ts`
 * (#3366). This module only produces the CSP headers (and the
 * Reporting-Endpoints header for an app with its own `/csp-report` intake).
 *
 * Most apps are statically rendered, so per-request nonces are impossible and
 * their policy uses `'unsafe-inline'` for scripts (Next inlines flight data).
 * Apps in `NONCE_APPS` set a nonce policy per request in their proxy instead.
 * The Report-Only header never blocks anything; an enforcing header is sent
 * only for apps in `ENFORCED_APPS`.
 *
 * Development (`isProduction: false`) emits no header: Next dev needs
 * `'unsafe-eval'` and websockets for HMR, and dev reports would only add noise.
 */

export type CspApp =
  | "docs"
  | "signal"
  | "bookings"
  | "account"
  | "mbia"
  | "elections"
  | "babydoll"
  | "admin"
  | "auth"
  | "cap"
  | "cms"
  | "events"
  | "gaa-admin"
  | "gms"
  | "gmsdash"
  | "hr"
  | "ops";

/**
 * The PostHog ingest hosts the signed-in funnels may reach. Defined here, not
 * in funnel-analytics.ts, because next.config loads this file under Node ESM,
 * which cannot resolve extensionless relative imports. funnel-analytics.ts
 * imports the constant from here.
 */
export const POSTHOG_INGEST_HOSTS = [
  "https://us.i.posthog.com",
  "https://eu.i.posthog.com",
] as const;

const GA_SCRIPT = ["https://www.googletagmanager.com"] as const;
const GA_CONNECT = [
  "https://www.google-analytics.com",
  "https://region1.google-analytics.com",
  "https://www.googletagmanager.com",
  // GA4 measurement hits (`/g/collect`) moved to this host.
  "https://www.google.com",
] as const;
const GA_IMG = [
  "https://www.google-analytics.com",
  "https://www.googletagmanager.com",
] as const;
const PROJECT_ID = /^\d+$/u;
const TURNSTILE = "https://challenges.cloudflare.com";
// Cloudflare Web Analytics: the edge injects this beacon into every site it
// serves, so it is part of the shared baseline for all apps.
const CLOUDFLARE_INSIGHTS_SCRIPT = "https://static.cloudflareinsights.com";
const CLOUDFLARE_INSIGHTS_CONNECT = "https://cloudflareinsights.com";

// Uploaded images (logos, covers, event pictures, profile photos): pages link
// the API's public file route, which redirects to the object store. Both
// environments' buckets are DigitalOcean Spaces in nyc3, addressed path-style
// (https://nyc3.digitaloceanspaces.com/<bucket>/...), and the browser uploads to
// the same host with a presigned PUT. Sentry CSP reports of 24 Nov 2026 (#1622).
const API_ORIGINS = [
  "https://api.barrels.gd",
  "https://api.staging.barrels.gd",
] as const;
const OBJECT_STORE = "https://nyc3.digitaloceanspaces.com";
const UPLOADED_IMAGES = [...API_ORIGINS, OBJECT_STORE] as const;

interface AppSources {
  connect: readonly string[];
  frame: readonly string[];
  img: readonly string[];
  script: readonly string[];
}

/**
 * Per-app extra sources, added to the shared baseline. Later apps add one
 * entry. The PostHog ingest hosts are listed for the signed-in funnel apps
 * (bookings, events, account), which send cookieless funnel events
 * (`funnel-analytics.ts`), and for the public sites whose consent prompt
 * starts PostHog from the run-time key after a visitor accepts (events and
 * signal; #2637). Connect only: the SDK is bundled, never loaded from
 * PostHog. Other apps stay without PostHog: gms and mbia are GAA's and GMS's
 * sites and wait for the owner's decision on a separate project and key per
 * client (ADR-0033, #2672); docs and elections are static exports with no
 * run-time key.
 */
export const APP_SOURCES: Record<CspApp, AppSources> = {
  // The static docs site posts its feedback form from the browser to the API.
  docs: {
    script: [...GA_SCRIPT, TURNSTILE],
    connect: [...GA_CONNECT, TURNSTILE, ...API_ORIGINS],
    img: GA_IMG,
    frame: [TURNSTILE],
  },
  // The static signal site posts its newsletter sign-up from the browser to the API.
  signal: {
    script: [...GA_SCRIPT, TURNSTILE],
    connect: [
      ...GA_CONNECT,
      TURNSTILE,
      ...API_ORIGINS,
      ...POSTHOG_INGEST_HOSTS,
    ],
    img: GA_IMG,
    frame: [TURNSTILE],
  },
  // Logos, covers and the studio upload: UPLOADED_IMAGES and OBJECT_STORE.
  // Cookieless funnel events to PostHog (connect only; no script loads).
  bookings: {
    script: [TURNSTILE],
    connect: [TURNSTILE, ...POSTHOG_INGEST_HOSTS, OBJECT_STORE],
    img: [...UPLOADED_IMAGES],
    frame: [TURNSTILE],
  },
  // Cookieless funnel events to PostHog (connect only). Profile photos are
  // served through the same-origin proxy and redirect to the object store
  // (UPLOADED_IMAGES); the photo upload is a presigned PUT to OBJECT_STORE.
  account: {
    script: [],
    connect: [...POSTHOG_INGEST_HOSTS, OBJECT_STORE],
    img: [...UPLOADED_IMAGES],
    frame: [],
  },
  // Staff HR app (hr.barrels.gd): server-rendered, no third-party scripts.
  hr: {
    script: [],
    connect: [],
    img: [],
    frame: [],
  },
  // GA4 in production (service-catalogue `mbia`); no PostHog project. The
  // static site calls the API from the browser (flight board, contact form);
  // the contact form's Turnstile widget is the only third party besides GA.
  mbia: {
    script: [...GA_SCRIPT, TURNSTILE],
    connect: [...GA_CONNECT, TURNSTILE, ...API_ORIGINS],
    img: GA_IMG,
    frame: [TURNSTILE],
  },
  // GA4 in production (service-catalogue `elections`); no PostHog project and
  // no forms, so no Turnstile. Search, atlas and forecast data are same-origin.
  elections: {
    script: [...GA_SCRIPT],
    connect: [...GA_CONNECT],
    img: GA_IMG,
    frame: [],
  },
  // No analytics (publicAnalytics false). The booking flow on /book and
  // /booking/[token] renders Turnstile when a site key is set. Booking calls
  // run server-side, so the API origin is not a browser source.
  babydoll: {
    script: [TURNSTILE],
    connect: [TURNSTILE],
    img: [],
    frame: [TURNSTILE],
  },
  // Staff console. Sentry only (added by the builder when a DSN is set). No
  // client-side API calls: the app reads FastAPI from the server.
  admin: {
    script: [],
    connect: [],
    img: [],
    frame: [],
  },
  // Sign-in. The email-code form renders Turnstile when its site key is set.
  // PostHogProvider is mounted without an `app`, so it never starts analytics.
  auth: {
    script: [TURNSTILE],
    connect: [TURNSTILE],
    img: [],
    frame: [TURNSTILE],
  },
  // Staff warning desk and public CAP hub. No third party: the map has no tile
  // source and its worker is a same-origin file (maplibre-gl-worker.mjs).
  cap: {
    script: [],
    connect: [],
    img: [],
    frame: [],
  },
  // Payload admin. No third-party origin in the code under apps/web/cms, and
  // the admin is same-origin. 'unsafe-eval' is not added: this change did not
  // verify that Payload's admin bundle needs it. The Report-Only window will
  // show an eval violation if it does, and the fix is then a reviewed change.
  cms: {
    script: [],
    connect: [],
    img: [],
    frame: [],
  },
  // GA4 in production (service-catalogue `events`) and consent-gated PostHog. The
  // Turnstile widget guards the ticket purchase start (#2349) once a site key is
  // set. Event images and avatars are same-origin /files/<id> links that
  // redirect to the object store (UPLOADED_IMAGES); organiser uploads are
  // presigned PUTs to OBJECT_STORE.
  // Cookieless funnel events and consent-gated PostHog (connect only; no script loads).
  events: {
    script: [...GA_SCRIPT, TURNSTILE],
    connect: [...GA_CONNECT, TURNSTILE, ...POSTHOG_INGEST_HOSTS, OBJECT_STORE],
    img: [...GA_IMG, ...UPLOADED_IMAGES],
    frame: [TURNSTILE],
  },
  // Operational console. Browser API calls use the same-origin proxy
  // (configureApiClient baseURL ""). The map worker is same-origin. The PDF and
  // forecast previews are iframes on blob: object URLs.
  "gaa-admin": {
    script: [],
    connect: [],
    // Staff profile photos: same-origin proxy that redirects to the object store.
    img: [OBJECT_STORE],
    frame: ["'self'", "blob:"],
  },
  // GA4 in production (service-catalogue `gms`). Turnstile guards the
  // newsletter and data-request forms: the widget is a frame, so the host is in
  // frame-src as well as script-src and connect-src (#2726). The other iframes
  // are the click-to-load media embeds (YouTube no-cookie, Facebook video,
  // SoundCloud). Unoptimised images load straight from the CMS host: on
  // staging today, and in production once the site runs on Workers (its build
  // sets `images.unoptimized`, next.config.ts), so both CMS media hosts are
  // listed (cms-images.ts). The same build loads the stock picture for posts
  // without one (editorial.ts) straight from Unsplash, so that host is listed
  // too.
  gms: {
    script: [...GA_SCRIPT, TURNSTILE],
    connect: [...GA_CONNECT, TURNSTILE],
    img: [
      ...GA_IMG,
      "https://cms.staging.barrels.gd",
      "https://cms.barrels.gd",
      "https://images.unsplash.com",
    ],
    frame: [
      "https://www.youtube-nocookie.com",
      "https://www.facebook.com",
      "https://w.soundcloud.com",
      TURNSTILE,
    ],
  },
  // Public GMS dashboard, server-rendered. Sentry only.
  gmsdash: {
    script: [],
    connect: [],
    img: [],
    frame: [],
  },
  // Staff operations picture and airport services. Browser API calls use the
  // same-origin proxy and the map worker is same-origin. The photos of a reported
  // cleaning problem (/janitor/problems) load from the object store.
  ops: {
    script: [],
    connect: [],
    img: [OBJECT_STORE],
    frame: [],
  },
};

export interface SentryReporting {
  /** Origin the browser SDK sends events to; must be in connect-src. */
  ingestOrigin: string;
  /** `https://<host>/api/<projectId>/security/?sentry_key=<key>[&sentry_environment=<env>]` */
  reportUrl: string;
}

/**
 * Derives Sentry's security-report endpoint from a DSN of the form
 * `https://<publicKey>@<host>/<projectId>`. The `/api/<projectId>/security/
 * ?sentry_key=` format is Sentry's documented CSP report endpoint (Security
 * Policy Reporting); `sentry_environment` is an optional query parameter.
 * Returns null for a missing or malformed DSN; never throws.
 */
export function sentryReporting(
  dsn: string | undefined,
  environment?: string
): SentryReporting | null {
  if (!dsn) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return null;
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const projectId = segments.at(-1);
  if (
    url.protocol !== "https:" ||
    !url.username ||
    !projectId ||
    !PROJECT_ID.test(projectId)
  ) {
    return null;
  }
  const prefix = segments
    .slice(0, -1)
    .map((segment) => `/${segment}`)
    .join("");
  const params = new URLSearchParams({ sentry_key: url.username });
  if (environment) {
    params.set("sentry_environment", environment);
  }
  return {
    reportUrl: `${url.origin}${prefix}/api/${projectId}/security/?${params.toString()}`,
    ingestOrigin: url.origin,
  };
}

/**
 * Apps that send an enforcing `Content-Security-Policy`, in addition to the
 * Report-Only header. Add an app here after a clean report window, or, before
 * its first production traffic and with no third-party origin, after a browser
 * walk of a production build (docs/security.md).
 */
export const ENFORCED_APPS: ReadonlySet<CspApp> = new Set<CspApp>([
  "admin",
  "account",
  "auth",
  "bookings",
  // Docker-hosted apps with a static policy (unsafe-inline scripts) and no
  // production CSP report for 14 days on 13 Dec 2026 (#2348; the one events
  // report was a Facebook script that should stay blocked).
  "cap",
  "events",
  // The public weather site: static policy, no production CSP report for 14
  // days with public traffic, checked 21 Dec 2026 (#2348).
  "gms",
  // Staff apps with no third-party origin, enforced before their first
  // production traffic: the evidence is a browser walk of a production build,
  // not a report window (#2348).
  "hr",
  "ops",
]);

/**
 * Apps whose proxy sets the policy per request with a fresh nonce
 * (`contentSecurityPolicyNonceHeaders`): `script-src` has `'nonce-<n>'` and
 * `'strict-dynamic'` and no `'unsafe-inline'`. `contentSecurityPolicyHeaders`
 * sends no CSP header for them, because a static header could not carry the
 * nonce. Nonces make every page of the app dynamically rendered (#2348):
 * admin from slice 2, account and auth from slice 3, bookings from slice 4,
 * gmsdash from slice 5, gaa-admin and hr from slice 6 (gmsdash and gaa-admin
 * are not yet in `ENFORCED_APPS`). An inline `<script>` the app renders itself
 * (next-themes' or the theme boot script) must carry the nonce, read with
 * `scriptNonceFromHeaders`.
 */
export const NONCE_APPS: ReadonlySet<CspApp> = new Set<CspApp>([
  "admin",
  "account",
  "auth",
  "bookings",
  "gaa-admin",
  "gmsdash",
  "hr",
  "ops",
]);

/**
 * Same-origin address the nonce apps send violation reports to. The app's
 * route handler (`createCspReportHandler`, csp-report.ts) strips the
 * addresses down to origin and a path template and forwards to Sentry, so a
 * manage-link token or a query string never leaves (ADR-0037, #3462).
 */
export const CSP_REPORT_PATH = "/csp-report";

/**
 * Apps whose browser reports to their own `/csp-report` route: every app with a
 * server to run one. A report sent straight to Sentry carries the page's full
 * address (tokens in a query string, `/preview?token=`) and reaches it from the
 * visitor's own connection; neither may happen (ADR-0037). The static exports
 * (docs, signal, mbia, elections, babydoll) have no route handler, so their
 * policy names no report address until there is an intake of our own (#2348).
 */
export const SAME_ORIGIN_REPORT_APPS: ReadonlySet<CspApp> = new Set<CspApp>([
  ...NONCE_APPS,
  "cap",
  "cms",
  "events",
  "gms",
]);

/** Where an app's browser sends violation reports; null when it has no intake. */
function reportTarget(app: CspApp): string | null {
  return SAME_ORIGIN_REPORT_APPS.has(app) ? CSP_REPORT_PATH : null;
}

export interface CspOptions {
  app: CspApp;
  /** Raw `NEXT_PUBLIC_SENTRY_DSN`; optional. */
  dsn?: string;
  /** `NEXT_PUBLIC_SENTRY_ENVIRONMENT`; optional. */
  environment?: string;
  /**
   * Per-request nonce. When set, `script-src` is `'self' 'nonce-<n>'
   * 'strict-dynamic'` plus the host list (which strict-dynamic browsers
   * ignore) and has no `'unsafe-inline'`.
   */
  nonce?: string;
  /**
   * Default true. When false the policy has no `report-uri` or `report-to`.
   * Only the enforcing header uses it: the Report-Only header of the same
   * policy already reports every violation, so the enforcing header must not
   * report too (that would send each violation twice).
   */
  reporting?: boolean;
}

/** Serialises the policy. Directive order is stable for tests and diffs. */
export function buildContentSecurityPolicy({
  app,
  dsn,
  environment,
  reporting = true,
  nonce,
}: CspOptions): string {
  const extra = APP_SOURCES[app];
  const sentry = sentryReporting(dsn, environment);
  const report = sentry && reporting ? reportTarget(app) : null;
  const directives: Record<string, readonly string[]> = {
    "default-src": ["'self'"],
    "script-src": nonce
      ? [
          "'self'",
          `'nonce-${nonce}'`,
          "'strict-dynamic'",
          CLOUDFLARE_INSIGHTS_SCRIPT,
          ...extra.script,
        ]
      : [
          "'self'",
          "'unsafe-inline'",
          CLOUDFLARE_INSIGHTS_SCRIPT,
          ...extra.script,
        ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...extra.img],
    "font-src": ["'self'"],
    "connect-src": [
      "'self'",
      CLOUDFLARE_INSIGHTS_CONNECT,
      ...extra.connect,
      ...(sentry ? [sentry.ingestOrigin] : []),
    ],
    "frame-src": extra.frame.length > 0 ? extra.frame : ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "frame-ancestors": ["'self'"],
    "worker-src": ["'self'"],
    ...(report
      ? {
          "report-uri": [report],
          "report-to": ["csp-endpoint"],
        }
      : {}),
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

export interface HeaderEntry {
  key: string;
  value: string;
}

/**
 * Headers for `next.config` `headers()`. Empty outside production.
 * Every app sends the Report-Only header. An app in `ENFORCED_APPS` also sends
 * the same policy enforcing, without reporting directives, so each violation is
 * reported once (by the Report-Only header) and blocked once.
 */
export function contentSecurityPolicyHeaders(
  options: CspOptions & { isProduction: boolean }
): HeaderEntry[] {
  if (!options.isProduction) {
    return [];
  }
  const headers: HeaderEntry[] = [];
  if (ENFORCED_APPS.has(options.app) && !NONCE_APPS.has(options.app)) {
    headers.push({
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy({ ...options, reporting: false }),
    });
  }
  if (!NONCE_APPS.has(options.app)) {
    headers.push({
      key: "Content-Security-Policy-Report-Only",
      value: buildContentSecurityPolicy(options),
    });
  }
  const report = reportTarget(options.app);
  if (report && sentryReporting(options.dsn, options.environment)) {
    headers.push({
      key: "Reporting-Endpoints",
      value: `csp-endpoint="${report}"`,
    });
  }
  return headers;
}

/** A fresh nonce: 128 random bits, base64. Call once per request. */
export function generateNonce(): string {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))
  );
}

/**
 * CSP headers for an app in `NONCE_APPS`, built in its proxy for one request.
 * Set the enforcing value on the forwarded request headers too: Next reads the
 * nonce from the request's `Content-Security-Policy` header and puts it on its
 * own scripts. An app not in `ENFORCED_APPS` gets only the Report-Only
 * header (the rollback path). Empty outside production (Next dev needs `'unsafe-eval'`).
 */
export function contentSecurityPolicyNonceHeaders(
  options: CspOptions & { isProduction: boolean; nonce: string }
): HeaderEntry[] {
  if (!options.isProduction) {
    return [];
  }
  const reportOnly: HeaderEntry = {
    key: "Content-Security-Policy-Report-Only",
    value: buildContentSecurityPolicy(options),
  };
  // Rollback: an app removed from ENFORCED_APPS is report-only, still nonced.
  if (!ENFORCED_APPS.has(options.app)) {
    return [reportOnly];
  }
  const headers: HeaderEntry[] = [
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy({ ...options, reporting: false }),
    },
  ];
  if (sentryReporting(options.dsn, options.environment)) {
    headers.push(reportOnly);
  }
  return headers;
}

/**
 * What Next sends for a page rendered per request, plus `no-transform`.
 * Next keeps a Cache-Control the proxy has already set.
 */
const DYNAMIC_PAGE_CACHE_CONTROL =
  "private, no-cache, no-store, max-age=0, must-revalidate";

/**
 * The Cache-Control for a response that carries a nonce policy: the existing
 * value (or Next's dynamic-page value) with `no-transform` added. Cloudflare
 * skips its HTML rewrites (Email Obfuscation, which injects
 * `/cdn-cgi/.../email-decode.min.js` without the nonce) when a response has
 * `no-transform`; under `'strict-dynamic'` that script is blocked and visitors
 * see "[email protected]" instead of the address (#2348).
 */
export function noTransformCacheControl(existing: string | null): string {
  const value = existing?.trim() || DYNAMIC_PAGE_CACHE_CONTROL;
  const directives = value.split(",").map((part) => part.trim().toLowerCase());
  return directives.includes("no-transform") ? value : `${value}, no-transform`;
}

const NONCE_SOURCE = /^'nonce-([A-Za-z0-9+/_-]+={0,2})'$/u;
const WHITESPACE = /\s+/u;

/**
 * The script nonce of this request, read from the CSP request header the proxy
 * forwards (enforcing first, then Report-Only on the rollback path), the same
 * way Next reads it for its own scripts. Undefined outside production, where
 * the proxy sends no policy. Pass it to an inline `<script>` the app renders.
 */
export function scriptNonceFromHeaders(headers: {
  get: (name: string) => string | null;
}): string | undefined {
  const policy =
    headers.get("content-security-policy") ??
    headers.get("content-security-policy-report-only");
  const directive = policy
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("script-src "));
  for (const source of directive?.split(WHITESPACE).slice(1) ?? []) {
    const match = NONCE_SOURCE.exec(source);
    if (match) {
      return match[1];
    }
  }
  return undefined;
}
