import { expect, test } from "../../kit";

// The profile API the account app reads through its own /api/v1 proxy.
const PROFILE_API = "/api/v1/auth/users/me/profile";
const ACCOUNT_HOME = /localhost:3018\/?$/u;

interface Profile {
  first_name: string;
  last_name: string;
  name_is_placeholder: boolean;
}

test("a signed-in person opens the profile and sees their name", {
  tag: ["@journey-account-profile", "@smoke"],
}, async ({ page }) => {
  // Single sign-on: the auth cookie from the setup state becomes an account session.
  await page.goto("/auth/start");
  await expect(page).toHaveURL(ACCOUNT_HOME);

  const response = await page.request.get(PROFILE_API);
  expect(response.status()).toBe(200);
  const profile = (await response.json()) as Profile;
  // The seed must give the account a real name (see the PR's seed gap).
  expect(profile.name_is_placeholder, "the seeded account has no name").toBe(
    false
  );
  const name = [profile.first_name, profile.last_name]
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ");

  await page.goto("/profile");
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
});
