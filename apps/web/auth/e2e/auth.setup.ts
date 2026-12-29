import { defineSignInSetup } from "../../../../tests/kit";
import { authJourney } from "./env";

// Signs each worker's seeded account in through the API and saves the session
// (tests/kit, #1259). The auth app's session cookie is `auth_session`.
defineSignInSetup({
  origin: authJourney.authOrigin,
  cookieName: "auth_session",
});
