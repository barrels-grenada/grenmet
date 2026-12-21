import {
  appUrl,
  brokenImages,
  expect,
  host,
  test,
  watchPageErrors,
} from "./staging";

const WEATHER_TITLE = /weather/iu;
const BRAND_LINE = /your spice weather/iu;
const ALERTS_TITLE = /alerts/iu;
const ISSUED_TITLE = /issued forecasts/iu;
const NOT_FOUND = /page not found/iu;
const EMAIL = /email/iu;
const AUTH_HOST = appUrl("auth", { loose: true });

// One screen for sign-in and sign-up (since 24 Nov 2026): the email, then
// Continue sends a code; a password sits behind "More ways to sign in". The
// agreement line above Continue says that continuing is the agreement (#3419).
const CONTINUE = /^continue$/iu;
const MORE_WAYS = /more ways to sign in/iu;
const WITH_PASSWORD = /sign in with a password/iu;

test.describe("public weather site", () => {
  test("the homepage shows the current weather with no errors or broken pictures", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "weather"));
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: WEATHER_TITLE })
    ).toBeAttached();
    await expect(page.getByText(BRAND_LINE).first()).toBeVisible();
    await expect(page.getByRole("navigation").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(await brokenImages(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("alerts and issued forecasts pages render", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    for (const [path, heading] of [
      ["/alerts", ALERTS_TITLE],
      ["/weather/issued", ISSUED_TITLE],
    ] as const) {
      const response = await page.goto(host(stagingDomain, "weather", path));
      expect(response?.status(), path).toBe(200);
      await expect(
        page.getByRole("heading", { level: 1, name: heading })
      ).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  // @staging-only: the issued-products list reads the weather database, which the journeys stack does not create (the API answers 503).
  test("the issued products feed is RSS", {
    tag: "@staging-only",
  }, async ({ page, stagingDomain }) => {
    // Through the page, not the request fixture, so the staging Access route
    // adds the service token (a Playwright API request would not carry it).
    const response = await page.goto(
      host(stagingDomain, "weather", "/weather/issued/feed.xml")
    );
    if (!response) throw new Error("no response for the issued products feed");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/rss+xml");
    expect(await response.text()).toContain('<rss version="2.0"');
  });

  test.describe("expects a 404", () => {
    test.use({ pageHealthExpectedStatuses: [404] });

    test("an unknown page is a real 404 page", async ({
      page,
      stagingDomain,
    }) => {
      const response = await page.goto(
        host(stagingDomain, "weather", "/journey-missing-page")
      );
      expect(response?.status()).toBe(404);
      await expect(page.getByText(NOT_FOUND).first()).toBeVisible();
    });
  });
});

test.describe("sign-in", () => {
  test("the sign-in page offers an emailed code, and a password behind More ways", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    await page.goto(host(stagingDomain, "auth"));
    await expect(page.getByLabel(EMAIL).first()).toBeVisible();
    await expect(page.getByRole("button", { name: CONTINUE })).toBeVisible();
    await page.getByText(MORE_WAYS).click();
    await expect(page.getByRole("link", { name: WITH_PASSWORD })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the staff portal sends a signed-out visitor to sign in", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "gms"));
    await expect(page).toHaveURL(AUTH_HOST);
    await expect(page.getByRole("button", { name: CONTINUE })).toBeVisible();
  });
});
