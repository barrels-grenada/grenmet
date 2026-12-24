import { expect, test } from "../../kit";
import { openDashboard } from "./open-dashboard";

test("a signed-in person opens the Access page", {
  tag: ["@journey-gmsdash-access"],
}, async ({ page }) => {
  await openDashboard(page);

  await page.goto("/access");
  await expect(
    page.getByRole("heading", { level: 1, name: "Access" })
  ).toBeVisible();
});
