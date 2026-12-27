import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { accountPool, processEnv } from "../../../../tests/kit";
import { agreeIfAsked } from "./agree";
import { requireJourneyApi } from "./journey-guard";

// Requires: pnpm start (Docker/FastAPI) + pnpm dev:web:auth running.
// These are the dedicated page sign-in tests (every other journey starts from
// the kit's storage state). They sign in by password, so they use the first
// pool account without a two-step secret: by default the first superuser the
// API seeds in a local environment (scripts/initial_data.py), with the
// placeholder values local development and CI both use. Two password sign-ins
// of one account do not conflict, so the workers may share it here. A two-step
// account is covered by two-step.spec.ts.
const account = () => {
  const plain = accountPool(processEnv).find((entry) => !entry.totpSecret);
  if (!plain) {
    throw new Error(
      "The account pool has no account without a two-step secret."
    );
  }
  return plain;
};

const RE_WRONG_CREDENTIALS = /incorrect email or password/iu;
const RE_PASSWORD_MODE = /method=password/u;

// The sign-in page leads with an emailed code; these cases use the password form.
const PASSWORD_SIGN_IN = "/?method=password";
const ACCOUNT_HOME = "http://account.e2e.test/";

// By role: the "Show password" button carries the word "password" as well.
const password = (page: Page) =>
  page.getByRole("textbox", { name: "Password" });

test.describe("Sign-in page", { tag: ["@journey-sign-in", "@smoke"] }, () => {
  // Every test here sends the pool account's real password (or a wrong one): the
  // journey stack check runs before any of them, and again before each send.
  test.beforeEach(async () => {
    await requireJourneyApi();
  });

  test("code-first — the emailed code is offered before the password", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Sign in or create an account" })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
    await expect(password(page)).toHaveCount(0);
    await page.getByText("More ways to sign in").click();
    await page.getByRole("link", { name: "Sign in with a password" }).click();
    await expect(password(page)).toBeVisible();
  });

  test("happy path — signs in and lands on the account home", async ({
    page,
  }) => {
    const { email, password: secret } = account();
    // The account app is another host; answer it with a stub page.
    await page.route("http://account.e2e.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<h1>Account home</h1>",
      })
    );
    await page.goto(PASSWORD_SIGN_IN);
    await page.getByLabel("Email address").fill(email);
    await password(page).fill(secret);
    await requireJourneyApi();
    await page.getByRole("button", { name: "Sign in" }).click();

    // A session now exists: auth sends the signed-in person to the account app
    // (by way of the Agree screen when the account has not agreed yet).
    await agreeIfAsked(page, ACCOUNT_HOME);
    await expect(page).toHaveURL(ACCOUNT_HOME);
    await expect(
      page.getByRole("heading", { level: 1, name: "Account home" })
    ).toBeVisible();
  });

  test("wrong password — shows error, stays on sign-in", async ({ page }) => {
    const { email } = account();
    await page.goto(PASSWORD_SIGN_IN);
    await page.getByLabel("Email address").fill(email);
    await password(page).fill("wrong-password");
    await requireJourneyApi();
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page.getByText(RE_WRONG_CREDENTIALS)).toBeVisible();
    await expect(page).toHaveURL(RE_PASSWORD_MODE);
  });

  test("returnTo — redirects to the requested path after sign-in", async ({
    page,
  }) => {
    const { email, password: secret } = account();
    // A plain allowed return host (AUTH_ALLOWED_RETURN_HOSTS in
    // playwright.config.ts), stubbed here. auth's own signed-in pages moved to
    // the account app, so the hop is always to another host.
    await page.route("https://return.e2e.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<h1>Back where you started</h1>",
      })
    );
    await page.goto(
      "/?method=password&returnTo=https%3A%2F%2Freturn.e2e.test%2Fdone"
    );
    await page.getByLabel("Email address").fill(email);
    await password(page).fill(secret);
    await requireJourneyApi();
    await page.getByRole("button", { name: "Sign in" }).click();

    // The exact address: the sign-in address carries the target as a
    // parameter too, so a pattern match would pass without any redirect.
    await expect(page).toHaveURL("https://return.e2e.test/done");
    await expect(
      page.getByRole("heading", { level: 1, name: "Back where you started" })
    ).toBeVisible();
  });
});
