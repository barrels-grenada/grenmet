import { expect, test } from "../../kit";

const DASH_HOME = /localhost:3013\/?$/u;

test("a signed-in person opens the Access page", {
  tag: ["@journey-gmsdash-access"],
}, async ({ page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(DASH_HOME);

  await page.goto("/access");
  await expect(
    page.getByRole("heading", { level: 1, name: "Access" })
  ).toBeVisible();
});
