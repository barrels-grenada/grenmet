import { test as setup } from "@playwright/test";
import { accountPool } from "./accounts";
import { processEnv } from "./env";
import { requireJourneyStack } from "./journey-guard";
import { signInViaApi, storageStatePath, writeStorageState } from "./session";
import { declinedConsent, sessionStorageState } from "./storage-state";

export interface SignInSetupOptions {
  /** How many worker accounts to sign in; defaults to the whole pool. */
  accounts?: number;
  /** The API base including its prefix; defaults to E2E_API_URL, then the local API. */
  apiUrl?: string;
  /** The app's session cookie name; "auth_session" for the auth app. */
  cookieName: string;
  /** The app's origin, e.g. "http://localhost:3000". */
  origin: string;
}

/**
 * Registers the setup tests of a "setup" Playwright project. Call it from a
 * `*.setup.ts` file. It signs in each worker's account through the API once and
 * saves the session as storage state, so no journey signs in through the page
 * except the dedicated sign-in and two-step tests. The projects that need a
 * session list `dependencies: ["setup"]` and use the kit's `test`.
 */
export function defineSignInSetup(options: SignInSetupOptions): void {
  const apiUrl =
    options.apiUrl ?? processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
  const pool = accountPool(processEnv).slice(0, options.accounts);
  for (const [index, account] of pool.entries()) {
    setup(`sign in account ${index} through the API`, async () => {
      // Refuse before any credential is sent: only the journey stack may sign in.
      await requireJourneyStack(apiUrl);
      const session = await signInViaApi(apiUrl, account);
      await writeStorageState(
        storageStatePath(index),
        sessionStorageState({
          cookieName: options.cookieName,
          sessionToken: session.sessionToken,
          expiresAt: session.expiresAt,
          origin: options.origin,
          origins: [declinedConsent(options.origin)],
        })
      );
    });
  }
}
