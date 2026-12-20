import { expect, host, test, watchPageErrors } from "./staging";

/**
 * Read-only journey: the Barrels Games home page lists Barrels Bingo with a
 * Sign in link in the shared header, and the Bingo projector loads its welcome
 * screen. Nothing is submitted and nothing is saved.
 */

const GAMES_HEADING = /^barrels games$/iu;
const BINGO_CARD = /^barrels bingo$/iu;
const SIGN_IN = /^sign in$/iu;
const AUTH_LINK = /^https:\/\/auth\.[^/]+\/\?.*app=games/u;
const PROJECTOR_HEADING = /barrels\s*bingo live/iu;
/** True only when the page itself is on Cloudflare Access, never a path or query naming it. */
function onCloudflareAccess(url: string): boolean {
  return new URL(url).hostname.endsWith(".cloudflareaccess.com");
}
const BEHIND_ACCESS =
  "games is behind Cloudflare Access on staging and the journeys hold no service token for it: accepted exception, as for admin in a11y.spec.ts (#4343, docs/testing.md)";

test.describe("Games, home and Bingo", {
  tag: "@journey-games-bingo",
}, () => {
  test("a visitor sees the game list and a Sign in link", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "games", "/"));
    test.skip(onCloudflareAccess(page.url()), BEHIND_ACCESS);
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: GAMES_HEADING })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { level: 2, name: BINGO_CARD })
    ).toBeVisible();
    await expect(page.getByRole("link", { name: SIGN_IN })).toHaveAttribute(
      "href",
      AUTH_LINK
    );
    expect(errors).toEqual([]);
  });

  test("the Bingo projector loads its welcome screen", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "games", "/bingo"));
    test.skip(onCloudflareAccess(page.url()), BEHIND_ACCESS);
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: PROJECTOR_HEADING })
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});
