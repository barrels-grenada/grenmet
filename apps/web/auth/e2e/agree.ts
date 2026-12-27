import type { Page } from "@playwright/test";

const AGREE_URL = /\/agree(\?|$)/u;

/**
 * A seeded account has no recorded agreement to the current Terms (#3419), so its
 * first sign-in lands on the "Agree" screen; later runs go straight on. Answer the
 * screen when it appears, then carry on to `destination`.
 */
export async function agreeIfAsked(page: Page, destination: RegExp) {
  await page.waitForURL(
    (url) => destination.test(url.href) || AGREE_URL.test(url.href)
  );
  if (AGREE_URL.test(page.url())) {
    await page.getByRole("button", { name: "Agree", exact: true }).click();
  }
}
