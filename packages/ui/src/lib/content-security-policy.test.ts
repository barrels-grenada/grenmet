import { describe, expect, it } from "vitest";
import type { CspApp } from "./content-security-policy";
import {
  APP_SOURCES,
  buildContentSecurityPolicy,
  contentSecurityPolicyHeaders,
  contentSecurityPolicyNonceHeaders,
  ENFORCED_APPS,
  generateNonce,
  NONCE_APPS,
  noTransformCacheControl,
  SAME_ORIGIN_REPORT_APPS,
  scriptNonceFromHeaders,
  sentryReporting,
} from "./content-security-policy";

const DSN = "https://abc123@o1.ingest.sentry.io/4507";
const SAME_ORIGIN_REPORT = "/csp-report";
const REPORT =
  "https://o1.ingest.sentry.io/api/4507/security/?sentry_key=abc123&sentry_environment=production";

const GA_CONNECT =
  "https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com https://www.google.com";

function expected(sentry: boolean, app: "docs" | "signal" = "docs"): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://www.googletagmanager.com https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://www.google-analytics.com https://www.googletagmanager.com",
    "font-src 'self'",
    `connect-src 'self' https://cloudflareinsights.com ${GA_CONNECT} https://challenges.cloudflare.com${" https://api.barrels.gd https://api.staging.barrels.gd"}${app === "signal" ? " https://us.i.posthog.com https://eu.i.posthog.com" : ""}${sentry ? " https://o1.ingest.sentry.io" : ""}`,
    "frame-src https://challenges.cloudflare.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "worker-src 'self'",
  ].join("; ");
}

describe("sentryReporting", () => {
  it("derives the security endpoint from a valid DSN", () => {
    expect(sentryReporting(DSN, "production")).toEqual({
      reportUrl: REPORT,
      ingestOrigin: "https://o1.ingest.sentry.io",
    });
  });

  it("omits the environment when unknown", () => {
    expect(sentryReporting(DSN)?.reportUrl).toBe(
      "https://o1.ingest.sentry.io/api/4507/security/?sentry_key=abc123"
    );
  });

  it("encodes the environment", () => {
    const url = sentryReporting(DSN, "a b;c")?.reportUrl ?? "";
    expect(url).toContain("sentry_environment=a+b%3Bc");
  });

  it.each([
    undefined,
    "",
    "not a url",
    "http://abc@host/1",
    "https://host/1",
    "https://abc@host/",
    "https://abc@host/notnumeric",
  ])("returns null for missing or malformed DSN %s", (dsn) => {
    expect(sentryReporting(dsn)).toBeNull();
  });
});

describe("buildContentSecurityPolicy", () => {
  it.each(["docs", "signal"] as const)(
    "serialises the %s policy with reporting",
    (app) => {
      expect(
        buildContentSecurityPolicy({ app, dsn: DSN, environment: "production" })
      ).toBe(expected(true, app));
    }
  );

  it("emits no reporting directives without a usable DSN", () => {
    for (const dsn of [undefined, "garbage"]) {
      const policy = buildContentSecurityPolicy({ app: "docs", dsn });
      expect(policy).toBe(expected(false));
      expect(policy).not.toContain("report-");
    }
  });

  it.each(["docs", "signal", "mbia", "elections", "babydoll"] as const)(
    "%s has no duplicate directives and no unsafe-eval",
    (app) => {
      const policy = buildContentSecurityPolicy({ app, dsn: DSN });
      const names = policy.split("; ").map((d) => d.split(" ")[0]);
      expect(new Set(names).size).toBe(names.length);
      expect(policy).not.toContain("unsafe-eval");
      expect(policy).not.toContain("report-sample");
      expect(policy).not.toContain("form-action");
    }
  );
});

describe("contentSecurityPolicyHeaders", () => {
  it("emits nothing outside production", () => {
    expect(
      contentSecurityPolicyHeaders({
        app: "docs",
        dsn: DSN,
        isProduction: false,
      })
    ).toEqual([]);
  });

  it("emits only Report-Only, with no report address, for a static site", () => {
    expect(
      contentSecurityPolicyHeaders({
        app: "docs",
        dsn: DSN,
        environment: "production",
        isProduction: true,
      })
    ).toEqual([
      { key: "Content-Security-Policy-Report-Only", value: expected(true) },
    ]);
  });

  it("omits Reporting-Endpoints and never sends an enforcing header", () => {
    const headers = contentSecurityPolicyHeaders({
      app: "signal",
      isProduction: true,
    });
    expect(headers.map((h) => h.key)).toEqual([
      "Content-Security-Policy-Report-Only",
    ]);
  });
});

const POSTHOG_HOSTS = "https://us.i.posthog.com https://eu.i.posthog.com";

// Uploaded images and the presigned upload host (#1622).
const OBJECT_STORE = "https://nyc3.digitaloceanspaces.com";
const UPLOADED_IMAGES = `https://api.barrels.gd https://api.staging.barrels.gd ${OBJECT_STORE}`;

describe("bookings policy", () => {
  // Turnstile guards the public booking form; funnel events go to PostHog.
  function expectedBookings(sentry: boolean): string {
    return [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com https://challenges.cloudflare.com",
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob: ${UPLOADED_IMAGES}`,
      "font-src 'self'",
      `connect-src 'self' https://cloudflareinsights.com https://challenges.cloudflare.com ${POSTHOG_HOSTS} ${OBJECT_STORE}${sentry ? " https://o1.ingest.sentry.io" : ""}`,
      "frame-src https://challenges.cloudflare.com",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'self'",
      "worker-src 'self'",
      ...(sentry
        ? [`report-uri ${SAME_ORIGIN_REPORT}`, "report-to csp-endpoint"]
        : []),
    ].join("; ");
  }

  it("serialises the policy with and without reporting", () => {
    expect(
      buildContentSecurityPolicy({
        app: "bookings",
        dsn: DSN,
        environment: "production",
      })
    ).toBe(expectedBookings(true));
    expect(buildContentSecurityPolicy({ app: "bookings" })).toBe(
      expectedBookings(false)
    );
  });

  it("is enforced in production and absent in development", () => {
    // Bookings is a nonce app: the proxy sends the policy, not next.config.
    expect(
      contentSecurityPolicyNonceHeaders({
        app: "bookings",
        isProduction: true,
        nonce: "n",
      }).map((h) => h.key)
    ).toEqual(["Content-Security-Policy"]);
    expect(
      contentSecurityPolicyNonceHeaders({
        app: "bookings",
        isProduction: false,
        nonce: "n",
      })
    ).toEqual([]);
  });
});

const TURNSTILE = "https://challenges.cloudflare.com";
const GA_SCRIPT = "https://www.googletagmanager.com";
const GA_IMG =
  "https://www.google-analytics.com https://www.googletagmanager.com";
const SENTRY_CONNECT = "https://o1.ingest.sentry.io";

const MBIA_API = "https://api.barrels.gd https://api.staging.barrels.gd";

describe("mbia policy (GA4, the contact form's Turnstile and the API origins)", () => {
  const connect = `connect-src 'self' https://cloudflareinsights.com ${GA_CONNECT} ${TURNSTILE} ${MBIA_API}`;
  const base = (connectSrc: string) => [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com ${GA_SCRIPT} ${TURNSTILE}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${GA_IMG}`,
    "font-src 'self'",
    connectSrc,
    `frame-src ${TURNSTILE}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "worker-src 'self'",
  ];

  it("serialises the exact policy with reporting", () => {
    expect(
      buildContentSecurityPolicy({
        app: "mbia",
        dsn: DSN,
        environment: "production",
      })
    ).toBe(base(`${connect} ${SENTRY_CONNECT}`).join("; "));
  });

  it("serialises the exact policy without reporting", () => {
    expect(buildContentSecurityPolicy({ app: "mbia" })).toBe(
      base(connect).join("; ")
    );
  });
});

describe("elections policy (GA4 only, no forms)", () => {
  it("serialises the exact policy with reporting", () => {
    expect(
      buildContentSecurityPolicy({
        app: "elections",
        dsn: DSN,
        environment: "production",
      })
    ).toBe(
      [
        "default-src 'self'",
        `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com ${GA_SCRIPT}`,
        "style-src 'self' 'unsafe-inline'",
        `img-src 'self' data: blob: ${GA_IMG}`,
        "font-src 'self'",
        `connect-src 'self' https://cloudflareinsights.com ${GA_CONNECT} ${SENTRY_CONNECT}`,
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "worker-src 'self'",
      ].join("; ")
    );
  });

  it("serialises the exact policy without reporting", () => {
    expect(buildContentSecurityPolicy({ app: "elections" })).toBe(
      [
        "default-src 'self'",
        `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com ${GA_SCRIPT}`,
        "style-src 'self' 'unsafe-inline'",
        `img-src 'self' data: blob: ${GA_IMG}`,
        "font-src 'self'",
        `connect-src 'self' https://cloudflareinsights.com ${GA_CONNECT}`,
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "worker-src 'self'",
      ].join("; ")
    );
  });
});

describe("babydoll policy (no analytics, Turnstile on /book)", () => {
  // Babydoll has no Sentry, so there is no reporting endpoint.
  const BABYDOLL_POLICY = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com ${TURNSTILE}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' https://cloudflareinsights.com ${TURNSTILE}`,
    `frame-src ${TURNSTILE}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "worker-src 'self'",
  ].join("; ");

  it("serialises the exact policy", () => {
    expect(buildContentSecurityPolicy({ app: "babydoll" })).toBe(
      BABYDOLL_POLICY
    );
  });
});

describe("Report-Only headers for the static apps", () => {
  it.each(["mbia", "elections", "babydoll"] as const)(
    "%s sends only Report-Only in production",
    (app) => {
      expect(
        contentSecurityPolicyHeaders({ app, isProduction: true }).map(
          (h) => h.key
        )
      ).toEqual(["Content-Security-Policy-Report-Only"]);
    }
  );

  it.each(["mbia", "elections"] as const)(
    "%s emits no header outside production",
    (app) => {
      expect(
        contentSecurityPolicyHeaders({ app, dsn: DSN, isProduction: false })
      ).toEqual([]);
    }
  );
});

// The eight apps that had no CSP before. Each row is the app's expected extras,
// written out by hand so a change to APP_SOURCES fails here and must be
// reviewed. A new CspApp needs its own row; nothing enforces that at compile time.
interface Extras {
  connect: string;
  frame: string;
  img: string;
  script: string;
}

const NO_EXTRAS: Extras = { script: "", connect: "", img: "", frame: "" };

const NEW_APP_EXTRAS: Record<
  "admin" | "auth" | "cap" | "cms" | "events" | "gaa-admin" | "gms" | "gmsdash",
  Extras
> = {
  admin: NO_EXTRAS,
  auth: { script: TURNSTILE, connect: TURNSTILE, img: "", frame: TURNSTILE },
  cap: NO_EXTRAS,
  cms: NO_EXTRAS,
  events: {
    script: `${GA_SCRIPT} ${TURNSTILE}`,
    connect: `${GA_CONNECT} ${TURNSTILE} ${POSTHOG_HOSTS} ${OBJECT_STORE}`,
    img: `${GA_IMG} ${UPLOADED_IMAGES}`,
    frame: TURNSTILE,
  },
  "gaa-admin": { ...NO_EXTRAS, img: OBJECT_STORE, frame: "'self' blob:" },
  gms: {
    script: `${GA_SCRIPT} ${TURNSTILE}`,
    connect: `${GA_CONNECT} ${TURNSTILE}`,
    img: `${GA_IMG} https://cms.staging.barrels.gd https://cms.barrels.gd https://images.unsplash.com`,
    frame: `https://www.youtube-nocookie.com https://www.facebook.com https://w.soundcloud.com ${TURNSTILE}`,
  },
  gmsdash: NO_EXTRAS,
};

/** Serialises the shared shape with one app's extras, the way the builder does. */
function policyWith(
  extras: Extras,
  sentry: boolean,
  report: string | null = null
): string {
  const add = (base: string, extra: string) =>
    extra ? `${base} ${extra}` : base;
  return [
    "default-src 'self'",
    add(
      "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
      extras.script
    ),
    "style-src 'self' 'unsafe-inline'",
    add("img-src 'self' data: blob:", extras.img),
    "font-src 'self'",
    add(
      add("connect-src 'self' https://cloudflareinsights.com", extras.connect),
      sentry ? SENTRY_CONNECT : ""
    ),
    `frame-src ${extras.frame || "'none'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
    "worker-src 'self'",
    ...(sentry && report
      ? [`report-uri ${report}`, "report-to csp-endpoint"]
      : []),
  ].join("; ");
}

describe("Report-Only policies for auth, cap, cms, events, gaa-admin, gms and gmsdash", () => {
  it.each(Object.keys(NEW_APP_EXTRAS) as (keyof typeof NEW_APP_EXTRAS)[])(
    "%s serialises its exact policy with and without reporting",
    (app) => {
      expect(
        buildContentSecurityPolicy({ app, dsn: DSN, environment: "production" })
      ).toBe(
        policyWith(
          NEW_APP_EXTRAS[app],
          true,
          SAME_ORIGIN_REPORT_APPS.has(app) ? SAME_ORIGIN_REPORT : REPORT
        )
      );
      expect(buildContentSecurityPolicy({ app })).toBe(
        policyWith(NEW_APP_EXTRAS[app], false)
      );
    }
  );

  it.each(
    (Object.keys(NEW_APP_EXTRAS) as (keyof typeof NEW_APP_EXTRAS)[]).filter(
      (app) => !(ENFORCED_APPS.has(app) || NONCE_APPS.has(app))
    )
  )(
    "%s sends only Report-Only in production and never an enforcing CSP",
    (app) => {
      const headers = contentSecurityPolicyHeaders({
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
      });
      expect(headers.map((h) => h.key)).toEqual([
        "Content-Security-Policy-Report-Only",
        "Reporting-Endpoints",
      ]);
      expect(headers[0]?.value).toBe(
        policyWith(
          NEW_APP_EXTRAS[app],
          true,
          SAME_ORIGIN_REPORT_APPS.has(app) ? SAME_ORIGIN_REPORT : REPORT
        )
      );
    }
  );

  it.each(Object.keys(NEW_APP_EXTRAS) as (keyof typeof NEW_APP_EXTRAS)[])(
    "%s emits no header outside production",
    (app) => {
      expect(
        contentSecurityPolicyHeaders({ app, dsn: DSN, isProduction: false })
      ).toEqual([]);
    }
  );

  it.each(Object.keys(NEW_APP_EXTRAS) as (keyof typeof NEW_APP_EXTRAS)[])(
    "%s has no unsafe-eval and no duplicate directives",
    (app) => {
      const policy = buildContentSecurityPolicy({ app, dsn: DSN });
      const names = policy.split("; ").map((d) => d.split(" ")[0]);
      expect(new Set(names).size).toBe(names.length);
      expect(policy).not.toContain("unsafe-eval");
    }
  );

  it("gaa-admin allows its own and blob: PDF frames only", () => {
    expect(buildContentSecurityPolicy({ app: "gaa-admin" })).toContain(
      "frame-src 'self' blob:;"
    );
  });

  it("gms allows the three click-to-load embeds, the Turnstile frame, both CMS image hosts and the stock-picture host", () => {
    const policy = buildContentSecurityPolicy({ app: "gms" });
    expect(policy).toContain(
      "frame-src https://www.youtube-nocookie.com https://www.facebook.com https://w.soundcloud.com https://challenges.cloudflare.com;"
    );
    expect(policy).toContain(
      "img-src 'self' data: blob: https://www.google-analytics.com https://www.googletagmanager.com https://cms.staging.barrels.gd https://cms.barrels.gd https://images.unsplash.com;"
    );
  });

  it("apps without third-party origins keep the shared baseline only", () => {
    for (const app of ["admin", "cap", "cms", "gmsdash"] as const) {
      expect(buildContentSecurityPolicy({ app })).toBe(
        [
          "default-src 'self'",
          "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self'",
          "connect-src 'self' https://cloudflareinsights.com",
          "frame-src 'none'",
          "object-src 'none'",
          "base-uri 'self'",
          "frame-ancestors 'self'",
          "worker-src 'self'",
        ].join("; ")
      );
    }
  });
});

/** Splits a serialised policy into directive name -> source tokens. */
function directivesOf(policy: string): Record<string, string[]> {
  return Object.fromEntries(
    policy.split("; ").map((directive) => {
      const [name, ...sources] = directive.split(" ");
      return [name, sources];
    })
  );
}

const CSP_APPS = Object.keys(APP_SOURCES) as CspApp[];

describe("shared Cloudflare Web Analytics sources", () => {
  it.each(CSP_APPS)(
    "%s allows the Cloudflare beacon script and report host",
    (app) => {
      const policy = directivesOf(buildContentSecurityPolicy({ app }));
      expect(policy["script-src"]).toContain(
        "https://static.cloudflareinsights.com"
      );
      expect(policy["connect-src"]).toContain("https://cloudflareinsights.com");
    }
  );
});

describe("Google Analytics measurement host", () => {
  it.each(["docs", "signal", "mbia", "elections", "events", "gms"] as const)(
    "%s sends GA4 hits to www.google.com",
    (app) => {
      const policy = directivesOf(buildContentSecurityPolicy({ app }));
      expect(policy["connect-src"]).toContain("https://www.google.com");
    }
  );

  // The funnel apps (bookings, events, account) and the Barrels sites whose
  // consent prompt starts PostHog from the run-time key (events, signal; #2637).
  it("lists the PostHog ingest hosts only for the apps that send to PostHog", () => {
    for (const app of ["bookings", "events", "account", "signal"] as const) {
      const policy = directivesOf(buildContentSecurityPolicy({ app }));
      expect(policy["connect-src"]).toContain("https://us.i.posthog.com");
      expect(policy["connect-src"]).toContain("https://eu.i.posthog.com");
      // Connect only: no PostHog script is loaded from any origin.
      expect(
        (policy["script-src"] ?? []).some((v) => v.includes("posthog"))
      ).toBe(false);
    }
    // gms and mbia are GAA's and GMS's sites: no shared PostHog project until
    // the owner decides (ADR-0033, #2672). Static exports (docs, elections)
    // have no /runtime-env.js, so no key.
    const others = (Object.keys(APP_SOURCES) as CspApp[]).filter(
      (app) => !["bookings", "events", "account", "signal"].includes(app)
    );
    for (const app of ["gms", "mbia", "docs", "elections"] as const) {
      expect(others).toContain(app);
    }
    for (const app of others) {
      const policy = directivesOf(buildContentSecurityPolicy({ app }));
      expect(
        (policy["connect-src"] ?? []).some((v) => v.includes("posthog"))
      ).toBe(false);
    }
  });

  it("does not add www.google.com to apps without analytics", () => {
    const policy = directivesOf(
      buildContentSecurityPolicy({ app: "babydoll" })
    );
    expect(policy["connect-src"]).not.toContain("https://www.google.com");
  });
});

describe("eval", () => {
  it.each(CSP_APPS)("%s never allows unsafe-eval", (app) => {
    expect(buildContentSecurityPolicy({ app })).not.toContain("unsafe-eval");
  });
});

describe("uploaded images and presigned uploads (#1622)", () => {
  it("lets the upload apps show stored images and upload to the object store", () => {
    for (const app of ["bookings", "events", "account"] as const) {
      const policy = directivesOf(buildContentSecurityPolicy({ app }));
      for (const origin of [
        "https://api.barrels.gd",
        "https://api.staging.barrels.gd",
        OBJECT_STORE,
      ]) {
        expect(policy["img-src"]).toContain(origin);
      }
      expect(policy["connect-src"]).toContain(OBJECT_STORE);
    }
  });

  it("adds exactly the API and object-store origins to account img-src (no bare https:)", () => {
    const img = directivesOf(buildContentSecurityPolicy({ app: "account" }))[
      "img-src"
    ];
    expect(img).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https://api.barrels.gd",
      "https://api.staging.barrels.gd",
      OBJECT_STORE,
    ]);
    expect(img).not.toContain("https:");
  });

  it("keeps the object store out of apps that upload nothing", () => {
    for (const app of ["docs", "cms", "gmsdash", "babydoll"] as const) {
      const policy = directivesOf(buildContentSecurityPolicy({ app }));
      expect(policy["connect-src"] ?? []).not.toContain(OBJECT_STORE);
      expect(policy["img-src"] ?? []).not.toContain(OBJECT_STORE);
    }
  });
});

const NONCE_SCRIPT = /script-src ([^;]*)/u;

describe("nonce apps (admin, account, auth)", () => {
  const scriptSources = (policy: string) =>
    NONCE_SCRIPT.exec(policy)?.[1]?.split(" ") ?? [];

  it("lists admin, account, auth, bookings, gaa-admin, gmsdash, hr and ops in NONCE_APPS", () => {
    expect([...NONCE_APPS].sort()).toEqual([
      "account",
      "admin",
      "auth",
      "bookings",
      "gaa-admin",
      "gmsdash",
      "hr",
      "ops",
    ]);
  });

  it("sends gmsdash a nonced Report-Only policy only, until it is enforced", () => {
    // Slice 5 of #2348: enforcing waits for a clean 7-day report window.
    expect(ENFORCED_APPS.has("gmsdash")).toBe(false);
    const headers = contentSecurityPolicyNonceHeaders({
      app: "gmsdash",
      dsn: DSN,
      isProduction: true,
      nonce: "abc123==",
    });
    expect(headers.map((h) => h.key)).toEqual([
      "Content-Security-Policy-Report-Only",
    ]);
    const policy = headers[0]?.value ?? "";
    const sources = scriptSources(policy);
    expect(sources).toContain("'nonce-abc123=='");
    expect(sources).toContain("'strict-dynamic'");
    expect(sources).not.toContain("'unsafe-inline'");
    expect(policy).not.toContain("'unsafe-eval'");
    expect(
      contentSecurityPolicyHeaders({
        app: "gmsdash",
        dsn: DSN,
        isProduction: true,
      }).map((h) => h.key)
    ).toEqual(["Reporting-Endpoints"]);
  });

  it.each(["gaa-admin"] as const)(
    "%s sends a nonced Report-Only policy only, until it is enforced",
    (app) => {
      expect(ENFORCED_APPS.has(app)).toBe(false);
      const headers = contentSecurityPolicyNonceHeaders({
        app,
        dsn: DSN,
        isProduction: true,
        nonce: "abc123==",
      });
      expect(headers.map((h) => h.key)).toEqual([
        "Content-Security-Policy-Report-Only",
      ]);
      const policy = headers[0]?.value ?? "";
      const sources = scriptSources(policy);
      expect(sources).toContain("'nonce-abc123=='");
      expect(sources).toContain("'strict-dynamic'");
      expect(sources).not.toContain("'unsafe-inline'");
      expect(policy).not.toContain("'unsafe-eval'");
    }
  );

  it("sends bookings a nonced enforcing policy and a Report-Only copy", () => {
    // #2348: enforced after a clean 7-day report window.
    expect(ENFORCED_APPS.has("bookings")).toBe(true);
    const headers = contentSecurityPolicyNonceHeaders({
      app: "bookings",
      dsn: DSN,
      isProduction: true,
      nonce: "abc123==",
    });
    expect(headers.map((h) => h.key)).toEqual([
      "Content-Security-Policy",
      "Content-Security-Policy-Report-Only",
    ]);
    const sources = scriptSources(headers[0]?.value ?? "");
    expect(sources).toContain("'nonce-abc123=='");
    expect(sources).toContain("'strict-dynamic'");
    expect(sources).not.toContain("'unsafe-inline'");
    expect(
      contentSecurityPolicyHeaders({
        app: "bookings",
        dsn: DSN,
        isProduction: true,
      }).map((h) => h.key)
    ).toEqual(["Reporting-Endpoints"]);
  });

  it.each(["admin", "account", "auth"] as const)(
    "%s gets no static CSP from next.config, only Reporting-Endpoints",
    (app) => {
      expect(
        contentSecurityPolicyHeaders({
          app,
          dsn: DSN,
          isProduction: true,
        }).map((h) => h.key)
      ).toEqual(["Reporting-Endpoints"]);
    }
  );

  it.each(["admin", "account", "auth"] as const)(
    "%s puts the nonce and strict-dynamic in script-src, never unsafe-inline",
    (app) => {
      const [enforcing, reportOnly] = contentSecurityPolicyNonceHeaders({
        app,
        dsn: DSN,
        isProduction: true,
        nonce: "abc123==",
      });
      expect(enforcing?.key).toBe("Content-Security-Policy");
      expect(reportOnly?.key).toBe("Content-Security-Policy-Report-Only");
      for (const header of [enforcing, reportOnly]) {
        const sources = scriptSources(header?.value ?? "");
        expect(sources).toContain("'nonce-abc123=='");
        expect(sources).toContain("'strict-dynamic'");
        expect(sources).not.toContain("'unsafe-inline'");
        expect(sources).not.toContain("'unsafe-eval'");
      }
      expect(enforcing?.value).not.toContain("report-");
      expect(reportOnly?.value).toContain("report-uri");
    }
  );

  it.each(["admin", "account", "auth"] as const)(
    "%s keeps style-src as before and emits nothing outside production",
    (app) => {
      const [enforcing] = contentSecurityPolicyNonceHeaders({
        app,
        isProduction: true,
        nonce: "n",
      });
      expect(enforcing?.value).toContain("style-src 'self' 'unsafe-inline'");
      expect(
        contentSecurityPolicyNonceHeaders({
          app,
          isProduction: false,
          nonce: "n",
        })
      ).toEqual([]);
    }
  );

  it("sends only Report-Only, still nonced, for an app not in ENFORCED_APPS", () => {
    // The rollback path: removing admin from ENFORCED_APPS has this effect.
    expect(ENFORCED_APPS.has("gmsdash")).toBe(false);
    const headers = contentSecurityPolicyNonceHeaders({
      app: "gmsdash",
      isProduction: true,
      nonce: "n1",
    });
    expect(headers.map((h) => h.key)).toEqual([
      "Content-Security-Policy-Report-Only",
    ]);
    expect(headers[0]?.value).toContain("'nonce-n1'");
    expect(headers[0]?.value).not.toContain(
      "script-src 'self' 'unsafe-inline'"
    );
  });

  it("generates a different nonce each call", () => {
    expect(generateNonce()).not.toBe(generateNonce());
  });

  it("makes the nonce from 16 random bytes, base64", () => {
    expect(atob(generateNonce())).toHaveLength(16);
  });
});

describe("noTransformCacheControl (Cloudflare rewrites, #2348)", () => {
  it("adds no-transform to Next's dynamic page value when none is set", () => {
    expect(noTransformCacheControl(null)).toBe(
      "private, no-cache, no-store, max-age=0, must-revalidate, no-transform"
    );
    expect(noTransformCacheControl("  ")).toContain("no-transform");
  });

  it("keeps an existing value and appends no-transform once", () => {
    expect(noTransformCacheControl("no-store")).toBe("no-store, no-transform");
    expect(noTransformCacheControl("no-store, No-Transform")).toBe(
      "no-store, No-Transform"
    );
  });
});

describe("scriptNonceFromHeaders", () => {
  const nonceHeaders = (app: CspApp, nonce: string) =>
    new Headers(
      contentSecurityPolicyNonceHeaders({
        app,
        dsn: DSN,
        isProduction: true,
        nonce,
      }).map(({ key, value }) => [key, value])
    );

  it.each(["admin", "account", "auth"] as const)(
    "reads back the nonce the %s proxy forwards",
    (app) => {
      const nonce = generateNonce();
      expect(scriptNonceFromHeaders(nonceHeaders(app, nonce))).toBe(nonce);
    }
  );

  it("reads the Report-Only header on the rollback path", () => {
    // gmsdash is not enforced: its nonce headers are Report-Only only.
    expect(scriptNonceFromHeaders(nonceHeaders("gmsdash", "bjE="))).toBe(
      "bjE="
    );
  });

  it("returns undefined without a policy or without a nonce", () => {
    expect(scriptNonceFromHeaders(new Headers())).toBeUndefined();
    expect(
      scriptNonceFromHeaders(
        new Headers({
          "content-security-policy": buildContentSecurityPolicy({
            app: "auth",
          }),
        })
      )
    ).toBeUndefined();
  });

  it("ignores a nonce outside script-src and a malformed one", () => {
    expect(
      scriptNonceFromHeaders(
        new Headers({
          "content-security-policy":
            "style-src 'nonce-c3R5bGU='; script-src 'self' 'nonce-bad\"x'",
        })
      )
    ).toBeUndefined();
  });
});

describe("the enforcing apps send an enforcing policy", () => {
  // The enforcing header is the same policy with the reporting directives
  // removed; the Report-Only header keeps them, so each violation is reported
  // once and blocked once.
  const withoutReporting = (policy: string) =>
    policy
      .split("; ")
      .filter((directive) => !directive.startsWith("report-"))
      .join("; ");

  it("lists the enforced apps in ENFORCED_APPS", () => {
    expect([...ENFORCED_APPS].sort()).toEqual([
      "account",
      "admin",
      "auth",
      "bookings",
      "cap",
      "events",
      "gms",
      "hr",
      "ops",
    ]);
  });

  it.each(["cap", "cms", "events"] as const)(
    "%s reports to its own /csp-report, never straight to Sentry",
    (app) => {
      const headers = contentSecurityPolicyHeaders({
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
      });
      const text = headers.map((h) => h.value).join("\n");
      expect(text).toContain("report-uri /csp-report;");
      expect(text).toContain('csp-endpoint="/csp-report"');
      expect(text).not.toContain("/security/?sentry_key=");
    }
  );

  // HR has no third party and ops only the stored photos: the whole enforced policy.
  it.each([
    ["hr", ""],
    ["ops", " https://nyc3.digitaloceanspaces.com"],
  ] as const)("%s enforces exactly this policy", (app, img) => {
    const [enforcing] = contentSecurityPolicyNonceHeaders({
      app,
      isProduction: true,
      nonce: "n",
    });
    expect(enforcing).toEqual({
      key: "Content-Security-Policy",
      value: [
        "default-src 'self'",
        "script-src 'self' 'nonce-n' 'strict-dynamic' https://static.cloudflareinsights.com",
        "style-src 'self' 'unsafe-inline'",
        `img-src 'self' data: blob:${img}`,
        "font-src 'self'",
        "connect-src 'self' https://cloudflareinsights.com",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
        "worker-src 'self'",
      ].join("; "),
    });
  });

  it.each(["cap", "events", "gms"] as const)(
    "%s enforces its static policy and keeps Report-Only with reporting",
    (app) => {
      const headers = contentSecurityPolicyHeaders({
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
      });
      const enforcing = headers.find(
        (h) => h.key === "Content-Security-Policy"
      );
      expect(enforcing?.value).toBeDefined();
      expect(enforcing?.value).not.toContain("report-");
      expect(
        headers.some((h) => h.key === "Content-Security-Policy-Report-Only")
      ).toBe(true);
    }
  );

  it("enforces script-src without unsafe-inline on every enforced app", () => {
    for (const app of [...ENFORCED_APPS].filter((a) => NONCE_APPS.has(a))) {
      const enforcing = contentSecurityPolicyNonceHeaders({
        app,
        isProduction: true,
        nonce: "n",
      })[0];
      expect(enforcing?.key).toBe("Content-Security-Policy");
      expect(directivesOf(enforcing?.value ?? "")["script-src"]).not.toContain(
        "'unsafe-inline'"
      );
    }
  });

  it("sends an enforcing CSP and keeps Report-Only with reporting", () => {
    const headers = contentSecurityPolicyNonceHeaders({
      app: "account",
      dsn: DSN,
      environment: "production",
      isProduction: true,
      nonce: "n",
    });
    expect(headers.map((h) => h.key)).toEqual([
      "Content-Security-Policy",
      "Content-Security-Policy-Report-Only",
    ]);
    const [enforcing, reportOnly] = headers;
    const policy = buildContentSecurityPolicy({
      app: "account",
      dsn: DSN,
      environment: "production",
      nonce: "n",
    });
    expect(enforcing?.value).toBe(withoutReporting(policy));
    expect(enforcing?.value).not.toContain("report-");
    expect(reportOnly?.value).toBe(policy);
    expect(reportOnly?.value).toContain(`report-uri ${SAME_ORIGIN_REPORT}`);
    expect(reportOnly?.value).not.toContain("sentry_key");
  });

  it("enforces the same directives as Report-Only, minus reporting", () => {
    const headers = contentSecurityPolicyNonceHeaders({
      app: "account",
      dsn: DSN,
      environment: "production",
      isProduction: true,
      nonce: "n",
    });
    expect(headers[0]?.value).toBe(withoutReporting(headers[1]?.value ?? ""));
  });

  it("still sends Sentry's ingest origin in connect-src when enforcing", () => {
    const enforcing = contentSecurityPolicyNonceHeaders({
      app: "account",
      dsn: DSN,
      isProduction: true,
      nonce: "n",
    })[0]?.value;
    expect(directivesOf(enforcing ?? "")["connect-src"]).toContain(
      "https://o1.ingest.sentry.io"
    );
  });

  it("enforces without a DSN, with no reporting and no Report-Only copy", () => {
    const headers = contentSecurityPolicyNonceHeaders({
      app: "account",
      isProduction: true,
      nonce: "n",
    });
    expect(headers.map((h) => h.key)).toEqual(["Content-Security-Policy"]);
    expect(headers[0]?.value).toBe(
      buildContentSecurityPolicy({ app: "account", nonce: "n" })
    );
  });

  it("does not enforce outside production", () => {
    expect(
      contentSecurityPolicyNonceHeaders({
        app: "account",
        dsn: DSN,
        isProduction: false,
        nonce: "n",
      })
    ).toEqual([]);
  });
});

// A bare `*` or a scheme-only source (`https:`) would allow any host.
const WILDCARD_SOURCE = /(^|\s)\*(\s|;|$)/u;
const SCHEME_ONLY_SOURCE = /https?:(\s|;|$)/u;

describe("account and auth enforce the same policy as their Report-Only header", () => {
  const withoutReporting = (policy: string) =>
    policy
      .split("; ")
      .filter((directive) => !directive.startsWith("report-"))
      .join("; ");

  it.each(["account", "auth"] as const)(
    "%s sends an enforcing CSP first, then Report-Only with reporting",
    (app) => {
      const headers = contentSecurityPolicyNonceHeaders({
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
        nonce: "n",
      });
      expect(headers.map((h) => h.key)).toEqual([
        "Content-Security-Policy",
        "Content-Security-Policy-Report-Only",
      ]);
      const [enforcing, reportOnly] = headers;
      expect(enforcing?.value).toBe(
        withoutReporting(
          buildContentSecurityPolicy({
            app,
            dsn: DSN,
            environment: "production",
            nonce: "n",
          })
        )
      );
      expect(enforcing?.value).not.toContain("report-");
      expect(reportOnly?.value).toBe(
        buildContentSecurityPolicy({
          app,
          dsn: DSN,
          environment: "production",
          nonce: "n",
        })
      );
    }
  );

  it.each(["account", "auth"] as const)(
    "%s enforces with no unsafe-eval and no wildcard source",
    (app) => {
      const enforcing =
        contentSecurityPolicyNonceHeaders({
          app,
          dsn: DSN,
          isProduction: true,
          nonce: "n",
        })[0]?.value ?? "";
      expect(enforcing).not.toContain("unsafe-eval");
      expect(enforcing).not.toMatch(WILDCARD_SOURCE);
      expect(enforcing).not.toMatch(SCHEME_ONLY_SOURCE);
    }
  );

  it.each(["account", "auth"] as const)(
    "%s does not enforce outside production",
    (app) => {
      expect(
        contentSecurityPolicyHeaders({ app, dsn: DSN, isProduction: false })
      ).toEqual([]);
      expect(
        contentSecurityPolicyNonceHeaders({
          app,
          dsn: DSN,
          isProduction: false,
          nonce: "n",
        })
      ).toEqual([]);
    }
  );
});

describe("enforced account and auth directives", () => {
  const enforcing = (app: "account" | "auth") =>
    directivesOf(
      contentSecurityPolicyNonceHeaders({
        app,
        dsn: DSN,
        isProduction: true,
        nonce: "n",
      })[0]?.value ?? ""
    );

  it.each(["account", "auth"] as const)(
    "%s keeps frame-ancestors 'self', object-src 'none' and base-uri 'self'",
    (app) => {
      const policy = enforcing(app);
      expect(policy["frame-ancestors"]).toEqual(["'self'"]);
      expect(policy["object-src"]).toEqual(["'none'"]);
      expect(policy["base-uri"]).toEqual(["'self'"]);
    }
  );

  it("auth allows Turnstile in script-src and frame-src when enforcing", () => {
    const policy = enforcing("auth");
    expect(policy["script-src"]).toContain(TURNSTILE);
    expect(policy["frame-src"]).toContain(TURNSTILE);
    expect(policy["connect-src"]).toContain(TURNSTILE);
  });

  it("account allows the API origins and the object store in img-src when enforcing", () => {
    const policy = enforcing("account");
    for (const origin of [
      "https://api.barrels.gd",
      "https://api.staging.barrels.gd",
      OBJECT_STORE,
    ]) {
      expect(policy["img-src"]).toContain(origin);
    }
  });
});

describe("the other apps stay Report-Only", () => {
  const others = CSP_APPS.filter((app) => !ENFORCED_APPS.has(app));

  it.each(others)(
    "%s never sends an enforcing Content-Security-Policy",
    (app) => {
      const options = {
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
      };
      // A nonce app that is not enforced yet (bookings) sends its Report-Only
      // policy from the proxy, not from next.config.
      const keys = (
        NONCE_APPS.has(app)
          ? contentSecurityPolicyNonceHeaders({ ...options, nonce: "n" })
          : contentSecurityPolicyHeaders(options)
      ).map((h) => h.key);
      expect(keys).toContain("Content-Security-Policy-Report-Only");
      expect(keys).not.toContain("Content-Security-Policy");
    }
  );
});

// Sentry Report-Only violations of 16–30 Nov 2026 (#2163). Each is covered by
// a source the apps already list, or by a code fix; none is allowed by adding
// 'unsafe-eval', Gravatar or data: fonts. These tests keep it that way.
describe("#2163 violations stay fixed without loosening the policy", () => {
  function everyPolicy(app: CspApp): string[] {
    const options = {
      app,
      dsn: DSN,
      environment: "production",
      isProduction: true,
    };
    // Nonce apps get their policy from the proxy, not from next.config.
    const headers = NONCE_APPS.has(app)
      ? contentSecurityPolicyNonceHeaders({ ...options, nonce: "n" })
      : contentSecurityPolicyHeaders(options);
    const policies = headers
      .filter((header) => header.key.startsWith("Content-Security-Policy"))
      .map((header) => header.value);
    expect(policies.length).toBeGreaterThan(0);
    return policies;
  }

  it.each(CSP_APPS)("%s never allows unsafe-eval in any header", (app) => {
    for (const policy of everyPolicy(app)) {
      expect(policy).not.toContain("unsafe-eval");
      expect(policy).not.toContain("wasm-unsafe-eval");
    }
  });

  it.each(CSP_APPS)("%s never lists Gravatar or data: fonts", (app) => {
    for (const policy of everyPolicy(app)) {
      expect(policy).not.toContain("gravatar.com");
      expect(directivesOf(policy)["font-src"]).toEqual(["'self'"]);
    }
  });

  it.each(CSP_APPS)(
    "%s keeps the Cloudflare beacon in script-src and connect-src in every header",
    (app) => {
      for (const policy of everyPolicy(app)) {
        const directives = directivesOf(policy);
        expect(directives["script-src"]).toContain(
          "https://static.cloudflareinsights.com"
        );
        expect(directives["connect-src"]).toContain(
          "https://cloudflareinsights.com"
        );
      }
    }
  );

  it("lets bookings show API and object-store images and upload to the store", () => {
    const policy = directivesOf(
      buildContentSecurityPolicy({ app: "bookings" })
    );
    expect(policy["img-src"]).toEqual(
      expect.arrayContaining(["'self'", "https://api.barrels.gd", OBJECT_STORE])
    );
    expect(policy["connect-src"]).toEqual(
      expect.arrayContaining(["'self'", OBJECT_STORE])
    );
  });

  it("lets www.google.com receive GA4 hits only in the GA4 apps", () => {
    const gaApps = ["docs", "signal", "mbia", "elections", "events", "gms"];
    const googleOrigin = new URL("https://www.google.com").origin;
    for (const app of CSP_APPS) {
      const connect = directivesOf(buildContentSecurityPolicy({ app }))[
        "connect-src"
      ];
      // Exact source match, element by element (not a substring test).
      const allowsGoogle = (connect ?? []).some(
        (source) => source === googleOrigin
      );
      expect(allowsGoogle).toBe(gaApps.includes(app));
    }
  });
});

// Sentry Report-Only violations of November to 5 December 2026 (#2726). Each
// row is the full list of hosts one app may reach, by directive, beyond the
// shared baseline ('self', data: and blob: images, the Cloudflare beacon and
// the Sentry ingest origin). The policy must list exactly these: a missing host
// is a gap the day the policy is enforced, an extra one is broader than the app
// needs. A new CspApp needs its own row (the Record type enforces that).
interface AppHosts {
  connect: readonly string[];
  frame: readonly string[];
  img: readonly string[];
  script: readonly string[];
}

const API_HOSTS = ["https://api.barrels.gd", "https://api.staging.barrels.gd"];
const STORED_IMAGE_HOSTS = [...API_HOSTS, OBJECT_STORE];
const GA_CONNECT_HOSTS = GA_CONNECT.split(" ");
const GA_IMG_HOSTS = GA_IMG.split(" ");
const POSTHOG = POSTHOG_HOSTS.split(" ");
const NO_HOSTS: AppHosts = { script: [], connect: [], img: [], frame: [] };
// A page that renders the Turnstile widget loads its script, opens its frame
// and lets the widget call home: all three directives name the host.
const TURNSTILE_ONLY: AppHosts = {
  script: [TURNSTILE],
  connect: [TURNSTILE],
  img: [],
  frame: [TURNSTILE],
};
const GA_AND_TURNSTILE: AppHosts = {
  script: [GA_SCRIPT, TURNSTILE],
  connect: [...GA_CONNECT_HOSTS, TURNSTILE],
  img: GA_IMG_HOSTS,
  frame: [TURNSTILE],
};

const HOSTS_BY_APP: Record<CspApp, AppHosts> = {
  // Feedback form: Turnstile, and a browser POST to the API.
  docs: {
    ...GA_AND_TURNSTILE,
    connect: [...GA_CONNECT_HOSTS, TURNSTILE, ...API_HOSTS],
  },
  // Newsletter sign-up: a browser POST to the API. Consent-gated PostHog starts
  // after a visitor accepts (#2637): connect only.
  signal: {
    ...GA_AND_TURNSTILE,
    connect: [...GA_CONNECT_HOSTS, TURNSTILE, ...API_HOSTS, ...POSTHOG],
  },
  // Booking form Turnstile; logos, covers and gallery pictures from the API's
  // public file route, which redirects to the object store; Studio uploads.
  bookings: {
    script: [TURNSTILE],
    connect: [TURNSTILE, ...POSTHOG, OBJECT_STORE],
    img: STORED_IMAGE_HOSTS,
    frame: [TURNSTILE],
  },
  // Profile photo: shown through a redirect to the store, uploaded straight to it.
  account: {
    script: [],
    connect: [...POSTHOG, OBJECT_STORE],
    img: STORED_IMAGE_HOSTS,
    frame: [],
  },
  hr: NO_HOSTS,
  mbia: {
    ...GA_AND_TURNSTILE,
    connect: [...GA_CONNECT_HOSTS, TURNSTILE, ...API_HOSTS],
  },
  elections: {
    script: [GA_SCRIPT],
    connect: GA_CONNECT_HOSTS,
    img: GA_IMG_HOSTS,
    frame: [],
  },
  babydoll: TURNSTILE_ONLY,
  admin: NO_HOSTS,
  auth: TURNSTILE_ONLY,
  cap: NO_HOSTS,
  cms: NO_HOSTS,
  // Ticket claim Turnstile; flyers and avatars redirect to the store; organiser uploads.
  events: {
    script: [GA_SCRIPT, TURNSTILE],
    connect: [...GA_CONNECT_HOSTS, TURNSTILE, ...POSTHOG, OBJECT_STORE],
    img: [...GA_IMG_HOSTS, ...STORED_IMAGE_HOSTS],
    frame: [TURNSTILE],
  },
  // Staff photos redirect to the store; PDF previews are blob: frames.
  "gaa-admin": {
    script: [],
    connect: [],
    img: [OBJECT_STORE],
    frame: ["'self'", "blob:"],
  },
  // Newsletter and data-request Turnstile, beside the click-to-load embeds.
  gms: {
    script: [GA_SCRIPT, TURNSTILE],
    connect: [...GA_CONNECT_HOSTS, TURNSTILE],
    img: [
      ...GA_IMG_HOSTS,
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
  gmsdash: NO_HOSTS,
  // Photos of reported cleaning problems.
  ops: { ...NO_HOSTS, img: [OBJECT_STORE] },
};

describe("#2726 each app allows the hosts it uses and nothing broader", () => {
  const sorted = (values: readonly string[] | undefined) =>
    [...(values ?? [])].sort();

  /**
   * True when the directive's parsed source list has this exact entry. Each
   * source is compared whole, never as a substring of the policy text.
   */
  function listsSource(app: CspApp, directive: string, source: string) {
    const sources = directivesOf(buildContentSecurityPolicy({ app }))[
      directive
    ];
    return new Set(sources ?? []).has(source);
  }

  it.each(CSP_APPS)("%s lists exactly its own hosts", (app) => {
    const policy = directivesOf(buildContentSecurityPolicy({ app, dsn: DSN }));
    const hosts = HOSTS_BY_APP[app];
    expect(sorted(policy["script-src"])).toEqual(
      sorted([
        "'self'",
        "'unsafe-inline'",
        "https://static.cloudflareinsights.com",
        ...hosts.script,
      ])
    );
    expect(sorted(policy["img-src"])).toEqual(
      sorted(["'self'", "data:", "blob:", ...hosts.img])
    );
    expect(sorted(policy["connect-src"])).toEqual(
      sorted([
        "'self'",
        "https://cloudflareinsights.com",
        SENTRY_CONNECT,
        ...hosts.connect,
      ])
    );
    expect(sorted(policy["frame-src"])).toEqual(
      sorted(hosts.frame.length > 0 ? hosts.frame : ["'none'"])
    );
  });

  // GRENMET-PRODUCTION-1N: the weather site's data-request form loaded the
  // Turnstile script but its frame was not allowed.
  it.each(CSP_APPS)(
    "%s allows Turnstile in script-src, connect-src and frame-src together or not at all",
    (app) => {
      const inScript = listsSource(app, "script-src", TURNSTILE);
      expect(listsSource(app, "connect-src", TURNSTILE)).toBe(inScript);
      expect(listsSource(app, "frame-src", TURNSTILE)).toBe(inScript);
    }
  );

  it("allows Turnstile on every app that renders the widget", () => {
    const widgetApps = CSP_APPS.filter((app) =>
      listsSource(app, "frame-src", TURNSTILE)
    );
    expect(widgetApps.sort()).toEqual([
      "auth",
      "babydoll",
      "bookings",
      "docs",
      "events",
      "gms",
      "mbia",
      "signal",
    ]);
  });

  it.each(CSP_APPS)(
    "%s has no wildcard, no bare scheme, no eval and no new unsafe-inline",
    (app) => {
      const policy = directivesOf(
        buildContentSecurityPolicy({ app, dsn: DSN })
      );
      for (const [name, sources] of Object.entries(policy)) {
        if (name === "report-uri" || name === "report-to") {
          continue;
        }
        for (const source of sources) {
          expect(source).not.toContain("*");
          expect(["https:", "http:", "wss:", "ws:"]).not.toContain(source);
          expect(source).not.toContain("unsafe-eval");
          if (source === "'unsafe-inline'") {
            expect(["script-src", "style-src"]).toContain(name);
          }
        }
      }
      // data: and blob: stay limited to images, and blob: to gaa-admin's frames.
      for (const name of ["script-src", "connect-src", "style-src"]) {
        expect(policy[name]).not.toContain("data:");
        expect(policy[name]).not.toContain("blob:");
      }
    }
  );

  it("names the object store for uploads only on the apps that upload from the browser", () => {
    const uploaders = CSP_APPS.filter((app) =>
      listsSource(app, "connect-src", OBJECT_STORE)
    );
    expect(uploaders.sort()).toEqual(["account", "bookings", "events"]);
  });
});

describe("same-origin report address for the nonce apps (#3462)", () => {
  it.each([...NONCE_APPS])(
    "%s sends reports to /csp-report, never straight to Sentry",
    (app) => {
      const endpoints = contentSecurityPolicyHeaders({
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
      }).find((h) => h.key === "Reporting-Endpoints");
      expect(endpoints?.value).toBe('csp-endpoint="/csp-report"');
      const policy = buildContentSecurityPolicy({ app, dsn: DSN, nonce: "n" });
      expect(policy).toContain("report-uri /csp-report");
      expect(policy).not.toContain("sentry_key");
    }
  );

  it.each(["docs", "signal", "mbia", "elections", "babydoll"] as const)(
    "names no report address for %s, which has no intake (#2348)",
    (app) => {
      const text = contentSecurityPolicyHeaders({
        app,
        dsn: DSN,
        environment: "production",
        isProduction: true,
      })
        .map((h) => h.value)
        .join("\n");
      expect(text).not.toContain("report-");
      expect(text).not.toContain("sentry_key");
    }
  );
});

describe("same-origin report apps (ADR-0037)", () => {
  it("is every app with a server, and gms keeps its static policy", () => {
    expect([...SAME_ORIGIN_REPORT_APPS].sort()).toEqual(
      [...NONCE_APPS, "cap", "cms", "events", "gms"].sort()
    );
    expect(NONCE_APPS.has("gms")).toBe(false);
  });

  it("sends gms reports to /csp-report, never to Sentry, in both headers", () => {
    const headers = contentSecurityPolicyHeaders({
      app: "gms",
      dsn: DSN,
      environment: "production",
      isProduction: true,
    });
    expect(headers.map((h) => h.key).sort()).toEqual([
      "Content-Security-Policy",
      "Content-Security-Policy-Report-Only",
      "Reporting-Endpoints",
    ]);
    const reportOnly = headers.find(
      (h) => h.key === "Content-Security-Policy-Report-Only"
    );
    expect(reportOnly?.value).toContain("report-uri /csp-report");
    expect(reportOnly?.value).not.toContain("/security/");
    expect(reportOnly?.value).toContain("'unsafe-inline'");
    expect(headers.find((h) => h.key === "Reporting-Endpoints")?.value).toBe(
      'csp-endpoint="/csp-report"'
    );
  });
});

describe("gms CMS images", () => {
  // The Workers build serves every image unoptimised, so the browser loads the
  // stock fallback picture (editorial.ts) straight from its host too.
  it.each([
    "https://cms.staging.barrels.gd",
    "https://cms.barrels.gd",
    "https://images.unsplash.com",
  ])(
    "allows %s in img-src (unoptimised images load straight from it)",
    (host) => {
      const policy = buildContentSecurityPolicy({ app: "gms" });
      const img = policy
        .split("; ")
        .find((directive) => directive.startsWith("img-src "));
      expect(img?.split(" ")).toContain(host);
    }
  );
});
