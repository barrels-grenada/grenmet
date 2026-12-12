import { expect, test } from "../../kit";

const ACCOUNT_HOME = /localhost:3018\/?$/u;

test("a signed-in person opens Apps and sees the Your apps and More apps shelves", {
  tag: ["@journey-account-apps", "@smoke"],
}, async ({ page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ACCOUNT_HOME);

  await page.goto("/apps");
  await expect(
    page.getByRole("heading", { level: 1, name: "Apps" })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your apps" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "More apps" })).toBeVisible();
});
