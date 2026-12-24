import type { Page } from "@playwright/test";
import { expect } from "../../kit";

const DASH_HOME = /localhost:3013\/?$/u;
const AGREE_URL = /\/agree(?:\?|$)/u;

/** Signs in to GMS Pro through the auth app's session and lands on its home. */
export async function openDashboard(page: Page): Promise<void> {
  await page.goto("/auth/start");
  // A seeded account has not agreed to the current Terms yet: answer that screen.
  await page.waitForURL(
    (url) => DASH_HOME.test(url.href) || AGREE_URL.test(url.href)
  );
  if (AGREE_URL.test(page.url())) {
    await page.getByRole("button", { exact: true, name: "Agree" }).click();
  }
  await expect(page).toHaveURL(DASH_HOME);
}
