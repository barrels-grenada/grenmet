import { expect, test } from "@playwright/test";

// No sign-in state: a visitor sees the public page and a way in.
test("a visitor sees the dashboard page and the sign-in link", {
  tag: ["@journey-gmsdash-signed-out"],
}, async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { level: 1, name: "GMS Dashboard" })
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Sign in to get started" })
  ).toHaveAttribute("href", "/auth/start");
});
