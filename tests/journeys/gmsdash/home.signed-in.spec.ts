import { expect, test } from "../../kit";
import { openDashboard } from "./open-dashboard";

// The seeded account belongs to an organisation without the gmsdash entitlement,
// so it opens the basic home: official warnings and forecast, no model guidance.
test("a signed-in person without GMS Pro access sees warnings and the forecast", {
  tag: ["@journey-gmsdash-home", "@smoke"],
}, async ({ page }) => {
  await openDashboard(page);

  await expect(
    page.getByRole("heading", { level: 1, name: "GMS Pro" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: "Warnings" })
  ).toBeVisible();
  await expect(page.getByText("Warnings unavailable.")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 2, name: "Forecast" })
  ).toBeVisible();
  await expect(page.getByText("not an official GMS forecast")).toHaveCount(0);
  await expect(
    page.getByRole("main").getByRole("link", { name: "Request access" })
  ).toHaveAttribute("href", "/access");
});
