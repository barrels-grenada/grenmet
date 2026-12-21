import { expect, test } from "@playwright/test";

// The weather site enforces its Content-Security-Policy in production
// (ENFORCED_APPS, #2348). The header exists only in a production build, so
// these run with E2E_WEB_SERVER=start (as the browser journeys workflow does)
// and are skipped against `pnpm dev`. Set NEXT_PUBLIC_SENTRY_DSN (an https
// address) at build time to also prove that violation reporting works; no
// report leaves the machine, the test answers the report request itself.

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

const CSP_REFUSAL = /content security policy|violates the following/iu;

test.describe("enforced content security policy", () => {
  // A development server sends no policy: only a production build is checked.
  test.beforeEach(async ({ request }) => {
    const response = await request.get("/");
    test.skip(
      !response.headers()["content-security-policy-report-only"],
      "the CSP header is only sent by a production build"
    );
  });

  test("sends an enforcing policy beside the Report-Only copy", async ({
    request,
  }) => {
    const response = await request.get("/");
    const headers = response.headers();
    const enforcing = headers["content-security-policy"];
    expect(enforcing).toBeDefined();
    // Enforcement does not report; the Report-Only copy does, once.
    expect(enforcing).not.toContain("report-");
    expect(headers["content-security-policy-report-only"]).toBeDefined();
    expect(enforcing).toContain("script-src 'self' 'unsafe-inline'");
  });

  for (const path of PAGES) {
    test(`${path} renders with no policy violation`, async ({ page }) => {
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
      // The bot-check widget keeps polling, so the network never goes idle.
      await page.waitForLoadState("load");
      await page.waitForTimeout(2000);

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
    const endpoints = (await request.get("/")).headers()["reporting-endpoints"];
    test.skip(
      !endpoints,
      "build without NEXT_PUBLIC_SENTRY_DSN: no report address to prove"
    );
    // Reports leave from the browser's network stack, which page.route does not
    // see; the DevTools protocol lists each queued report and its target. The
    // fake report host never receives anything, so no test report can reach
    // the real Sentry project.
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
