import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

// Browser error monitoring loads after the sign-in page is usable (#2718).
// These run against the page itself and need no API. With the production build
// (E2E_WEB_SERVER=start, as in CI) they also prove that the lazily loaded SDK
// and its report pass the enforced content security policy.

const ENVELOPE = "**/api/4242/envelope/**";
const PUBLIC_ENV = /Object\.freeze\((?<values>\{.*?\})\)/u;
const CSP_REFUSAL = /content security policy/iu;
const UNHANDLED_ERROR = "auto.browser.global_handlers.onerror";
const EARLY_ERROR = "e2e error raised before the monitoring SDK loaded";

/** The settings object inside the body of /runtime-env.js. */
function publicSettings(body: string): Record<string, string> {
  return JSON.parse(PUBLIC_ENV.exec(body)?.groups?.values ?? "{}") as Record<
    string,
    string
  >;
}

/** Sentry's global marker: present only once the SDK has been loaded and started. */
const sdkLoaded = (page: Page) => page.evaluate(() => "__SENTRY__" in window);

/**
 * Serve the page's real public settings plus a DSN on the page's own origin,
 * so the report is a same-origin request the test can read.
 */
async function withDsn(page: Page) {
  await page.route("**/runtime-env.js", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const values = publicSettings(body);
    const origin = new URL(route.request().url());
    const dsn = `${origin.protocol}//e2e@${origin.host}/4242`;
    const merged = JSON.stringify({ ...values, NEXT_PUBLIC_SENTRY_DSN: dsn });
    await route.fulfill({
      body: body.replace(PUBLIC_ENV, `Object.freeze(${merged})`),
      response,
    });
  });
}

/** The tests decide when the SDK loads: the page never reports itself idle. */
async function neverIdle(page: Page) {
  await page.addInitScript(() => {
    window.requestIdleCallback = () => 0;
  });
}

/**
 * The script URLs that only exist because the SDK was loaded: what a page with
 * a DSN fetches once the first interaction starts it, minus what it had loaded
 * by then. A build's chunk names are stable, so the same URLs can be looked
 * for on a page that has no DSN.
 */
async function sdkChunkUrls(page: Page): Promise<string[]> {
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(request.url());
  });
  await withDsn(page);
  await neverIdle(page);
  await page.route(ENVELOPE, (route) =>
    route.fulfill({ body: "{}", contentType: "application/json" })
  );
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const before = new Set(scripts);
  await page.getByRole("heading").first().click();
  await expect.poll(() => sdkLoaded(page)).toBe(true);
  return scripts.filter((url) => !before.has(url));
}

function throwUncaught(page: Page, message: string) {
  return page.evaluate((text) => {
    setTimeout(() => {
      throw new Error(text);
    }, 0);
  }, message);
}

test.describe("Browser error monitoring", () => {
  test("loads after the page is usable and reports an error raised before it loaded", async ({
    page,
  }) => {
    const refusals: string[] = [];
    page.on("console", (message) => {
      if (CSP_REFUSAL.test(message.text())) refusals.push(message.text());
    });
    const reports: string[] = [];
    await page.route(ENVELOPE, async (route) => {
      reports.push(route.request().postDataBuffer()?.toString("utf8") ?? "");
      await route.fulfill({ body: "{}", contentType: "application/json" });
    });
    await withDsn(page);
    await neverIdle(page);

    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Sign in or create an account" })
    ).toBeVisible();
    await page.waitForLoadState("load");
    expect(await sdkLoaded(page)).toBe(false);

    // Raised while the SDK is still absent: it is kept, the SDK is fetched, and
    // the error is sent once the SDK has started.
    await throwUncaught(page, EARLY_ERROR);
    await expect.poll(() => sdkLoaded(page)).toBe(true);
    await expect
      .poll(() => reports.some((report) => report.includes(UNHANDLED_ERROR)))
      .toBe(true);
    const report = reports.find((sent) => sent.includes(UNHANDLED_ERROR)) ?? "";
    expect(report).toContain('"handled":false');
    // The privacy scrubbing applies to a buffered error too: its text is not sent.
    expect(report).not.toContain(EARLY_ERROR);
    expect(refusals).toEqual([]);
  });

  test("loads on the first interaction", async ({ page }) => {
    await withDsn(page);
    await neverIdle(page);
    await page.route(ENVELOPE, (route) =>
      route.fulfill({ body: "{}", contentType: "application/json" })
    );
    await page.goto("/");
    await page.waitForLoadState("load");
    expect(await sdkLoaded(page)).toBe(false);
    await page.getByRole("heading").first().click();
    await expect.poll(() => sdkLoaded(page)).toBe(true);
  });

  test("never loads the SDK when no DSN is set", async ({ page, context }) => {
    const sdkChunks = await sdkChunkUrls(await context.newPage());
    expect(sdkChunks.length).toBeGreaterThan(0);
    await page.route("**/runtime-env.js", async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      const values = publicSettings(body);
      const { NEXT_PUBLIC_SENTRY_DSN: _dsn, ...rest } = values;
      await route.fulfill({
        body: body.replace(
          PUBLIC_ENV,
          `Object.freeze(${JSON.stringify(rest)})`
        ),
        response,
      });
    });
    const scripts: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") scripts.push(request.url());
    });
    await page.goto("/");
    await page.waitForLoadState("load");
    // The sign-in page loads its passkey code on demand once it hydrates; let
    // that settle so only scripts caused by the click are counted below.
    await page.waitForLoadState("networkidle");
    const before = scripts.length;
    await page.getByRole("heading").first().click();
    await throwUncaught(page, "e2e error with monitoring off");
    await page.waitForTimeout(1000);
    expect(await sdkLoaded(page)).toBe(false);
    expect(scripts.slice(before)).toEqual([]);
    // Not even fetched earlier (before the baseline above was taken).
    expect(scripts.filter((url) => sdkChunks.includes(url))).toEqual([]);
  });
});
