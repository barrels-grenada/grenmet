import { defineSignInSetup } from "../../kit";

// Signs each worker's seeded account in through the auth app's API and saves the
// session (tests/kit). The account app's own session is made by single sign-on
// from the auth app's cookie, so the journey starts from this state and signs in
// nowhere on a page.
defineSignInSetup({
  origin: "http://localhost:3000",
  cookieName: "auth_session",
});
