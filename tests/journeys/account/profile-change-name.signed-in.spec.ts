import { expect, test } from "../../kit";

const ACCOUNT_HOME = /localhost:3018\/?$/u;
const PROFILE_PAGE = /localhost:3018\/profile(\?saved=name)?$/u;

test("a signed-in person changes their name and sees it on the profile", {
  tag: ["@journey-account-change-name"],
}, async ({ data, page }) => {
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ACCOUNT_HOME);

  // A unique first name per run, so a stale page cannot pass for a saved one.
  const firstName = data.name("Journey");

  await page.goto("/profile/name");
  await page.getByLabel("First name").fill(firstName);
  await page.getByRole("button", { name: "Save name" }).click();

  await expect(page).toHaveURL(PROFILE_PAGE);
  await expect(page.getByText(firstName).first()).toBeVisible();
});
