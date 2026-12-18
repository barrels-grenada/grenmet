import { appUrl, expect, host, test } from "./staging";

/**
 * Read-only journey (#3611, ADR-0086): Bookings has no sign-in form of its own.
 * A signed-out visitor who opens the studio, or Bookings' own /signin, is handed
 * to the one Barrels front door, which names the app. No account is needed, so
 * this journey always runs. The signed-in half is bookings-front-door.signed-in.spec.ts.
 */

const AUTH_CONTINUE = appUrl("auth", { path: "/continue", query: true });
const AUTH_SIGN_IN = appUrl("auth", { path: "/", query: true });
const NAMES_BOOKINGS = /signing in to Bookings with your Barrels account/iu;

test.describe("Bookings, the front door", {
  tag: "@journey-bookings-front-door",
}, () => {
  test("the studio hands a signed-out visitor to auth, naming Bookings", async ({
    page,
    stagingDomain,
  }) => {
    await page.goto(host(stagingDomain, "bookings", "/studio"));
    await expect(page).toHaveURL(AUTH_SIGN_IN);
    expect(new URL(page.url()).searchParams.get("app")).toBe("bookings");
    await expect(page.getByText(NAMES_BOOKINGS)).toBeVisible();
    // The sign-in form is auth's; the Bookings origin never asks for a password.
    await expect(page.getByLabel("Email address").first()).toBeVisible();
  });

  test("Bookings' /signin starts the same hand-off", async ({
    page,
    stagingDomain,
  }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(request.url()));
    await page.goto(host(stagingDomain, "bookings", "/signin"));
    await expect(page).toHaveURL(AUTH_SIGN_IN);
    expect(
      requested.some(
        (url) =>
          AUTH_CONTINUE.test(url) &&
          new URL(url).searchParams.get("app") === "bookings"
      ),
      "the hand-off went through auth /continue"
    ).toBe(true);
  });
});
