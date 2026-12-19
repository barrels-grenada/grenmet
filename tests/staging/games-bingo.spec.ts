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

test.describe("Games, home and Bingo", {
  tag: "@journey-games-bingo",
}, () => {
  test("a visitor sees the game list and a Sign in link", async ({
    page,
    stagingDomain,
  }) => {
    const errors = watchPageErrors(page);
    const response = await page.goto(host(stagingDomain, "games", "/"));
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
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: PROJECTOR_HEADING })
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});
