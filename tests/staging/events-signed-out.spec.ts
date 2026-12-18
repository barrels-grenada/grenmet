import { EVENTS_ACCESS_USE } from "./access-headers";
import {
  appUrl,
  brokenImages,
  expect,
  host,
  test,
  watchPageErrors,
} from "./staging";

// Read-only journeys for Barrels Events beyond the home and listing check in
// products.spec.ts: another public page, and the member and organiser pages
// that must send a signed-out visitor to the Barrels sign-in. The Events site
// sits behind Cloudflare Access, so the file carries the service token
// (access-headers.ts) and records no trace, screenshot or video.
test.use(EVENTS_ACCESS_USE);

const AUTH_HOST_URL = appUrl("auth");
const NAMES_EVENTS = /signing in to Events with your Barrels account/iu;
const GROUPS = /groups & meetups/iu;
const PROTECTED_PATHS = ["/dash", "/dash/events", "/me", "/me/tickets"];

test.describe("Barrels Events, signed out", {
  // @staging-only: the Events site (3009) is not in the journeys stack and sits behind a Cloudflare Access token on staging.
  tag: ["@journey-events-signed-out", "@staging-only"],
}, () => {
  test("the groups page renders with no errors or broken pictures", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "events", "/groups"));
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: GROUPS })
    ).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(await brokenImages(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("/sign-in hands a visitor to the Barrels sign-in", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "events", "/sign-in"));
    await expect(page).toHaveURL(AUTH_HOST_URL);
    expect(new URL(page.url()).searchParams.get("app")).toBe("events");
    await expect(page.getByText(NAMES_EVENTS)).toBeVisible();
  });

  for (const path of PROTECTED_PATHS) {
    test(`${path} sends a signed-out visitor to sign-in`, async ({
      page,
      stagingDomain,
    }) => {
      const errors = watchPageErrors(page);
      await page.goto(host(stagingDomain, "events", path));
      await expect(page).toHaveURL(AUTH_HOST_URL);
      expect(new URL(page.url()).searchParams.get("app")).toBe("events");
      await expect(page.getByText(NAMES_EVENTS)).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
});
