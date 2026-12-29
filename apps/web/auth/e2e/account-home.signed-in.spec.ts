import { expect, test } from "../../../../tests/kit";
import { ACCOUNT_HOME } from "./account-stub";

// Starts signed in from the setup project's storage state: no page sign-in.
// The dedicated sign-in and two-step journeys are sign-in.spec.ts and
// two-step.spec.ts.

const REDIRECT = 307;

test("a signed-in visit to the sign-in page is sent to the account home", {
  tag: "@journey-sign-in-session",
}, async ({ context }) => {
  // The account app is another host that does not exist here, so read the
  // redirect itself instead of following it. The request carries the cookies
  // of the signed-in storage state, so the answer proves the session works.
  const response = await context.request.get("/", { maxRedirects: 0 });
  expect(response.status()).toBe(REDIRECT);
  expect(response.headers().location).toMatch(ACCOUNT_HOME);
});
