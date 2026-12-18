import { EVENTS_ACCESS_USE } from "./access-headers";
import { brokenImages, expect, host, test, watchPageErrors } from "./staging";

// Read-only journeys for Barrels Events and Barrels Bookings: the public pages
// render with no page errors, and a missing page is a clear "not found" that
// search engines are told not to index. Paid orders and deposits need sign-in
// and test payments, so they are not covered here.
//
// The Events site sits behind Cloudflare Access, so this file carries the service
// token (access-headers.ts, routeEventsRequest). Its options are set at file
// level, where Playwright allows trace and screenshot settings: no trace,
// screenshot or video is recorded for any test here, Bookings included, which read
// public pages only.
test.use(EVENTS_ACCESS_USE);

const EVENTS_HOME = /find your people/iu;
const WHATS_ON = /what.s on/iu;
const BOOKINGS_HOME = /book any appointment/iu;
const NOT_FOUND = /not found/iu;
const NOINDEX = /noindex/iu;

// @staging-only: the Events site (3009) is not in the journeys stack and sits behind Access on staging.
test.describe("Barrels Events", { tag: "@staging-only" }, () => {
  test("the home and listing pages render with no errors or broken pictures", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    for (const [path, heading] of [
      ["/", EVENTS_HOME],
      ["/events", WHATS_ON],
    ] as const) {
      const response = await page.goto(host(stagingDomain, "events", path));
      expect(response?.status(), path).toBe(200);
      await expect(
        page.getByRole("heading", { level: 1, name: heading })
      ).toBeVisible();
    }
    await page.waitForLoadState("networkidle");
    expect(await brokenImages(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test.describe("expects a 404", () => {
    test.use({ pageHealthExpectedStatuses: [404] });

    test("a missing event is a real 404 that says so and is not indexed", async ({
      page,
      stagingDomain,
    }) => {
      const response = await page.goto(
        host(stagingDomain, "events", "/events/staging-journey-no-such-event")
      );
      expect(response?.status()).toBe(404);
      await expect(
        page.getByRole("heading", { level: 1, name: NOT_FOUND })
      ).toBeVisible();
      await expect(page.locator('head meta[name="robots"]')).toHaveAttribute(
        "content",
        NOINDEX
      );
    });
  });
});

test.describe("Barrels Bookings", () => {
  test("the home page renders with no errors", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "bookings"));
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: BOOKINGS_HOME })
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  test.describe("expects a 404", () => {
    test.use({ pageHealthExpectedStatuses: [404] });

    test("a booking page that does not exist is a real 404", async ({
      page,
      stagingDomain,
    }) => {
      const response = await page.goto(
        host(stagingDomain, "bookings", "/staging-journey-no-such-studio")
      );
      expect(response?.status()).toBe(404);
      await expect(
        page.getByRole("heading", { level: 1, name: NOT_FOUND })
      ).toBeVisible();
    });
  });
});
