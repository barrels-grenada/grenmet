import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";

// Browser error monitoring loads after the page is usable (#2745; the pattern
// comes from the sign-in app, #2718). These run against the home page, which
// renders with or without the API. The content security policy of this app is
// report-only, so unlike the sign-in app's journey nothing here asserts on it.

const ENVELOPE = "**/api/4242/envelope/**";
const PUBLIC_ENV = /Object\.freeze\((?<values>\{.*?\})\)/u;
const UNHANDLED_ERROR = "auto.browser.global_handlers.onerror";
const EARLY_ERROR = "e2e error raised before the monitoring SDK loaded";
const TEXT_ERROR = "e2e text thrown before the monitoring SDK loaded";
// Fixed script text (no code built from a value); it must match TEXT_ERROR.
const TEXT_ERROR_SCRIPT_BODY =
  'setTimeout(() => { throw "e2e text thrown before the monitoring SDK loaded"; }, 0);';
const TEXT_ERROR_SCRIPT = "/e2e-text-error.js";
// Stands in for something private in the address of the page.
const PRIVATE_QUERY = "e2e-private-address-value";
const FIRST_LINE = /"lineno":1[,}]/u;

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
    const reports: string[] = [];
    await page.route(ENVELOPE, async (route) => {
      reports.push(route.request().postDataBuffer()?.toString("utf8") ?? "");
      await route.fulfill({ body: "{}", contentType: "application/json" });
    });
    await withDsn(page);
    await neverIdle(page);

    await page.goto("/");
    await expect(page.getByRole("main")).toBeVisible();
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
  });

  test("keeps the script file and line of a text-only error, and nothing of the page address", async ({
    page,
  }) => {
    const reports: string[] = [];
    await page.route(ENVELOPE, async (route) => {
      reports.push(route.request().postDataBuffer()?.toString("utf8") ?? "");
      await route.fulfill({ body: "{}", contentType: "application/json" });
    });
    // A script file that throws text, not an Error: the browser reports the
    // text with the file and position, and there is no stack.
    await page.route(`**${TEXT_ERROR_SCRIPT}`, (route) =>
      route.fulfill({
        body: TEXT_ERROR_SCRIPT_BODY,
        contentType: "text/javascript",
      })
    );
    await withDsn(page);
    await neverIdle(page);

    await page.goto(`/?visitor=${PRIVATE_QUERY}`);
    await page.waitForLoadState("load");
    expect(await sdkLoaded(page)).toBe(false);

    await page.addScriptTag({ url: TEXT_ERROR_SCRIPT });
    await expect
      .poll(() => reports.some((report) => report.includes(UNHANDLED_ERROR)))
      .toBe(true);
    const report = reports.find((sent) => sent.includes(UNHANDLED_ERROR)) ?? "";
    // The SDK read the replayed position as a stack frame.
    expect(report).toContain(`${TEXT_ERROR_SCRIPT}"`);
    expect(report).toMatch(FIRST_LINE);
    // Scrubbed like any other error, and the page address is not in it.
    expect(report).not.toContain(TEXT_ERROR);
    expect(report).not.toContain(PRIVATE_QUERY);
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
    await page.getByRole("main").click({ position: { x: 2, y: 2 } });
    await expect.poll(() => sdkLoaded(page)).toBe(true);
  });

  test("never loads the SDK when no DSN is set", async ({ page }) => {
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
    const before = scripts.length;
    await page.getByRole("main").click({ position: { x: 2, y: 2 } });
    await throwUncaught(page, "e2e error with monitoring off");
    await page.waitForTimeout(1000);
    expect(await sdkLoaded(page)).toBe(false);
    expect(scripts.slice(before)).toEqual([]);
  });
});
