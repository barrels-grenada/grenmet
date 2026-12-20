import { stat } from "node:fs/promises";
import type { E2eAccount } from "../../../../tests/kit";
import {
  declinedConsent,
  processEnv,
  sessionStorageState,
  signInViaApi,
  storageStatePath,
  writeStorageState,
} from "../../../../tests/kit";

// The setups sign in through POST /auth/sessions, which opens an account session
// (not GMS Admin's own staff session). Staff routes accept an account session only
// within 10 minutes of its sign-in (#3842), and a journey may start later than
// that after the setup project (other journeys, retries). Each journey therefore
// asks for its storage state through `freshStorageState`, which signs in again
// when the saved one is older than `FRESH_FOR_MS`.

export const API_URL = processEnv.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";
const ORIGIN = "http://localhost:3001";
/** Under the API's 10-minute window, with room for the journey itself. */
export const FRESH_FOR_MS = 5 * 60 * 1000;

/** Signs `account` in through the API and saves it as storage state `index`. */
export async function signInToStorage(
  index: number,
  account: E2eAccount
): Promise<string> {
  const session = await signInViaApi(API_URL, account);
  const file = storageStatePath(index);
  await writeStorageState(
    file,
    sessionStorageState({
      cookieName: "admin_session",
      sessionToken: session.sessionToken,
      expiresAt: session.expiresAt,
      origin: ORIGIN,
      origins: [declinedConsent(ORIGIN)],
    })
  );
  return session.sessionToken;
}

/** The storage state file `index`, signed in again first when it is old. */
export async function freshStorageState(
  index: number,
  account: E2eAccount | undefined,
  now: () => number = Date.now
): Promise<string> {
  if (!account) {
    throw new Error("No e2e account is configured.");
  }
  const file = storageStatePath(index);
  const saved = await stat(file).catch(() => null);
  if (saved === null || now() - saved.mtimeMs > FRESH_FOR_MS) {
    await signInToStorage(index, account);
  }
  return file;
}
