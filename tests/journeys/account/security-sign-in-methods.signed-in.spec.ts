import { expect, test } from "../../kit";

const ACCOUNT_HOME = /localhost:3018\/?$/u;

test("a signed-in person sees their sign-in methods on the security page", {
  tag: ["@journey-account-security", "@smoke"],
}, async ({ page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ACCOUNT_HOME);

  await page.goto("/security");
  await expect(
    page.getByRole("heading", { level: 1, name: "Security" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Two-step verification" })
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Sign-in methods" })
  ).toBeVisible();
  // Each way to sign in has its own row under "Sign-in methods".
  for (const method of ["Email", "Password", "Google"]) {
    await expect(page.getByText(method, { exact: true }).first()).toBeVisible();
  }
});
