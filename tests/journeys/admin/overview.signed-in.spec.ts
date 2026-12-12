import { expect, test } from "../../kit";

const ADMIN_HOME = /localhost:3012\/?$/u;

test("a Barrels superuser opens the console and sees the Overview and its status cards", {
  tag: ["@journey-admin-overview", "@smoke"],
}, async ({ page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ADMIN_HOME);

  await expect(
    page.getByRole("heading", { level: 1, name: "Overview" })
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Status" })).toBeVisible();
  await expect(page.getByText("Barrels control plane")).toBeVisible();
});
