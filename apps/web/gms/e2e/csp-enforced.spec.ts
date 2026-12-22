import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

// The weather site enforces its Content-Security-Policy in production
// (ENFORCED_APPS, #2348). The header exists only in a production build, so
// these run with E2E_WEB_SERVER=start (as the browser journeys workflow does)
// and are skipped against `pnpm dev`. Set NEXT_PUBLIC_SENTRY_DSN (an https
// address on a dummy host such as csp-e2e.ingest.example.test) at build time to
// also prove that violation reporting works locally; CI skips that test.

const PAGES = [
  "/",
  "/alerts",
  "/about",
  "/weather/radar",
  "/weather/satellite",
  "/weather/models",
  "/weather/lightning",
  "/weather/nowcast",
  "/marine/wave-model",
  "/climate/newsletter",
  "/climate/data-request",
  "/privacy",
];

const DUMMY_INGEST_HOST =
  /connect-src[^;]*https:\/\/[^\s;/]*(?:\.invalid|example)/u;
const CSP_REFUSAL = /content security policy|violates the following/iu;

test.describe("enforced content security policy", {
  tag: "@journey-gms-csp-enforced",
}, () => {
  // A development server sends no policy: only a production build is checked.
  test.beforeEach(async ({ request }) => {
    const response = await request.get("/");
    test.skip(
      !response.headers()["content-security-policy-report-only"],
      "the CSP header is only sent by a production build"
    );
  });

  test("sends an enforcing policy beside the Report-Only copy", {
    tag: "@smoke",
  }, async ({ request }) => {
    const response = await request.get("/");
    const headers = response.headers();
    const enforcing = headers["content-security-policy"];
    expect(enforcing).toBeDefined();
    // Enforcement does not report; the Report-Only copy does, once.
    expect(enforcing).not.toContain("report-");
    expect(headers["content-security-policy-report-only"]).toBeDefined();
    expect(enforcing).toContain("script-src 'self' 'unsafe-inline'");
  });

  test("the report route takes a report and answers 204 without echoing a token", {
    tag: "@smoke",
  }, async ({ request }) => {
    const secret = "preview-token-secret-value-01";
    const response = await request.post("/csp-report", {
      headers: { "content-type": "application/csp-report" },
      data: JSON.stringify({
        "csp-report": {
          "document-uri": `${"https://weather.barrels.gd"}/climate/newsletter/preferences?token=${secret}`,
          "blocked-uri": "inline",
          "violated-directive": "script-src-elem",
        },
      }),
    });
    expect(response.status()).toBe(204);
    expect(await response.text()).not.toContain(secret);
  });

  for (const path of PAGES) {
    test(`${path} renders with no policy violation`, { tag: "@smoke" }, async ({
      page,
    }) => {
      const messages: string[] = [];
      page.on("console", (message) => {
        if (CSP_REFUSAL.test(message.text())) {
          messages.push(message.text());
        }
      });
      await page.addInitScript(() => {
        const win = window as unknown as { __cspViolations: string[] };
        win.__cspViolations = [];
        document.addEventListener("securitypolicyviolation", (event) => {
          win.__cspViolations.push(
            `${event.violatedDirective} ${event.blockedURI}`
          );
        });
      });

      const response = await page.goto(path, { waitUntil: "domcontentloaded" });
      expect(response?.status()).toBe(200);
      // Give late loads the chance to fire. The bot-check widget may keep
      // polling, so the network need not go idle: stop waiting after 10 s.
      await page.waitForLoadState("load");
      await page
        .waitForLoadState("networkidle", { timeout: 10_000 })
        .catch(() => undefined);

      const violations = await page.evaluate(
        () =>
          (window as unknown as { __cspViolations: string[] }).__cspViolations
      );
      expect(violations).toEqual([]);
      expect(messages).toEqual([]);
    });
  }

  test("a blocked load is refused and reported to the report address", async ({
    page,
    request,
  }) => {
    const headers = (await request.get("/")).headers();
    const endpoints = headers["reporting-endpoints"];
    // Local only: CI builds without a DSN, so this is skipped there. The report
    // goes to this site's own /csp-report route (ADR-0037), which forwards a
    // scrubbed copy to the Sentry address of the build; it runs only when that
    // address is a dummy host (".invalid" or "example"), so no test report can
    // reach the real Sentry project.
    test.skip(
      !(
        endpoints &&
        DUMMY_INGEST_HOST.test(
          headers["content-security-policy-report-only"] ?? ""
        )
      ),
      "needs a build with a dummy https NEXT_PUBLIC_SENTRY_DSN (host with .invalid or example); skipped in CI"
    );
    expect(endpoints).toBe('csp-endpoint="/csp-report"');
    // Reports leave from the browser's network stack, which page.route does not
    // see; the DevTools protocol lists each queued report and its target.
    const reports: { url: string; body: string }[] = [];
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Network.reportingApiReportAdded", ({ report }) => {
      reports.push({
        url: report.destination ?? "",
        body: JSON.stringify(report.body),
      });
    });
    await cdp.send("Network.enable");
    await cdp.send("Network.enableReportingApi", { enable: true });

    await page.goto("/about", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle");
    const refused = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener("securitypolicyviolation", (event) =>
            resolve(`${event.violatedDirective} ${event.blockedURI}`)
          );
          const img = document.createElement("img");
          img.src = "https://csp-e2e-blocked.example.test/probe.png";
          document.body.append(img);
        })
    );
    expect(refused).toContain("img-src");

    await expect
      .poll(() => reports.length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    expect(reports.map((report) => report.url)).toContain("csp-endpoint");
    expect(JSON.stringify(reports)).toContain("csp-e2e-blocked.example.test");
  });
});

// The weather site's analytics run only on its production address and only
// after the visitor accepts (packages/ui consent and analytics-policy). The
// page is therefore served at https://weather.barrels.gd by forwarding each
// request to the local production build, with its real response headers. The
// Google hosts are answered by stand-ins here, so no real visit is counted: a
// request that reaches a stand-in has already passed the browser's policy
// check, and a refusal raises a violation event instead.
const PRODUCTION_ORIGIN = "https://weather.barrels.gd";
const CONSENT_LOCAL_KEY = "barrels-analytics-consent-v1";
const GOOGLE_HOSTS = [
  "www.googletagmanager.com",
  "www.google-analytics.com",
  "region1.google-analytics.com",
  "www.google.com",
];
const EMBED_HOSTS = [
  "www.youtube-nocookie.com",
  "www.facebook.com",
  "w.soundcloud.com",
];

async function serveAsProduction(page: Page, seen: string[]) {
  await page.addInitScript((key) => {
    localStorage.setItem(
      key,
      JSON.stringify({
        value: "accepted",
        expires: Date.now() + 24 * 60 * 60 * 1000,
      })
    );
    const win = window as unknown as { __cspViolations: string[] };
    win.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      win.__cspViolations.push(
        `${event.violatedDirective} ${event.blockedURI}`
      );
    });
  }, CONSENT_LOCAL_KEY);
  await page.route(`${PRODUCTION_ORIGIN}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({
      url: `http://localhost:3003${pathname}${search}`,
    });
    await route.fulfill({ response });
  });
  await page.route(
    (url) => [...GOOGLE_HOSTS, ...EMBED_HOSTS].includes(url.hostname),
    async (route) => {
      const url = new URL(route.request().url());
      seen.push(`${url.hostname}${url.pathname}`);
      if (url.pathname.endsWith("/gtag/js")) {
        // Stand-in for Google's loader: the calls GA4 makes once it runs.
        await route.fulfill({
          contentType: "text/javascript",
          body: `fetch("https://region1.google-analytics.com/g/collect?v=2", {method: "POST", mode: "no-cors"});
fetch("https://www.google.com/g/collect?v=2", {method: "POST", mode: "no-cors"});
new Image().src = "https://www.google-analytics.com/collect?v=1";`,
        });
        return;
      }
      await route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>stand-in</title>",
      });
    }
  );
}

const violationsOf = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __cspViolations: string[] }).__cspViolations
  );

test.describe("enforced content security policy with analytics accepted", {
  tag: "@journey-gms-csp-enforced",
}, () => {
  test.beforeEach(async ({ request }) => {
    const response = await request.get("/");
    test.skip(
      !response.headers()["content-security-policy-report-only"],
      "the CSP header is only sent by a production build"
    );
  });

  // Background prefetches (`?_rsc=`) can still be in a forwarding route when a
  // test ends; drop the routes so a late one cannot fail the test (#2348).
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    // Nothing may reach a real host between unrouteAll and the page closing.
    await page.route("**", (route) => route.abort());
  });

  for (const path of ["/", "/about"]) {
    test(`${path} loads the Google tag and its collect calls without a violation`, {
      tag: "@smoke",
    }, async ({ page }) => {
      const seen: string[] = [];
      await serveAsProduction(page, seen);
      await page.goto(`${PRODUCTION_ORIGIN}${path}`, {
        waitUntil: "domcontentloaded",
      });
      await expect
        .poll(() => seen.some((entry) => entry.endsWith("/gtag/js")), {
          timeout: 20_000,
        })
        .toBe(true);
      // The stand-in loader's collect calls are the late loads: wait for each.
      for (const host of [
        "region1.google-analytics.com",
        "www.google.com",
        "www.google-analytics.com",
      ]) {
        await expect
          .poll(() => seen.some((entry) => entry.startsWith(host)), {
            timeout: 20_000,
          })
          .toBe(true);
      }
      expect(await violationsOf(page)).toEqual([]);
    });
  }

  test("the three click-to-load embed hosts pass frame-src", {
    tag: "@smoke",
  }, async ({ page }) => {
    // No CMS post with media exists in a local build, so the frames the
    // component builds (click-to-load-media.tsx) are added directly.
    const seen: string[] = [];
    await serveAsProduction(page, seen);
    await page.goto(`${PRODUCTION_ORIGIN}/about`, {
      waitUntil: "domcontentloaded",
    });
    await page.evaluate((hosts) => {
      for (const host of hosts) {
        const frame = document.createElement("iframe");
        frame.src = `https://${host}/embed/probe`;
        document.body.append(frame);
      }
    }, EMBED_HOSTS);
    await expect
      .poll(() =>
        EMBED_HOSTS.every((host) => seen.some((e) => e.startsWith(host)))
      )
      .toBe(true);
    expect(await violationsOf(page)).toEqual([]);
  });
});
