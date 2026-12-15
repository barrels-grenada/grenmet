import { expect, test } from "../../kit";

const DASH_HOME = /localhost:3013\/?$/u;

test("a signed-in person opens the dashboard and sees the guidance notice and their organisations", {
  tag: ["@journey-gmsdash-home", "@smoke"],
}, async ({ page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(DASH_HOME);

  await expect(
    page.getByRole("heading", { level: 1, name: "GMS Dashboard" })
  ).toBeVisible();
  await expect(page.getByText("not an official GMS forecast")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "How access works" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Your organisations" })
  ).toBeVisible();
});
