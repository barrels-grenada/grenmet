import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { E2eAccount } from "./accounts";
import { requireJourneyStack } from "./journey-guard";
import type { StorageStateFile } from "./storage-state";
import { claimTotp } from "./totp";
import { waitOutTheLimit } from "./wait-out-limit";

const TRAILING_SLASH = /\/$/u;

/** Where the setup project writes each worker's signed-in state (gitignored). */
export function storageStatePath(
  parallelIndex: number,
  root = join(process.cwd(), "playwright", ".auth")
): string {
  return join(root, `account-${parallelIndex}.json`);
}

export interface ApiSession {
  expiresAt: string;
  sessionToken: string;
}

/**
 * Signs in through the API (POST /auth/sessions), not the page. It refuses unless
 * the API is the journey stack (requireJourneyStack). A two-step account sends a
 * claimed authenticator code (never one a sign-in already used). When the suites
 * before it used up the API's sign-ins for this minute, it waits for the next.
 * Only the status is reported on failure; no credential is printed.
 */
export async function signInViaApi(
  apiUrl: string,
  account: E2eAccount,
  fetchImpl: typeof fetch = fetch,
  wait?: (ms: number) => Promise<void>
): Promise<ApiSession> {
  // Every credential POST in the kit and the app setups comes through here, so the
  // journey-stack check guards them all. During a wait another API can take over the
  // port, so it runs at the start of each try, before a TOTP step is claimed, and
  // again directly before the POST, because the claim can wait too.
  const response = await waitOutTheLimit(async () => {
    await requireJourneyStack(apiUrl, fetchImpl);
    // A new code each time: one claimed before a wait is too old after it.
    const totpCode = account.totpSecret
      ? await claimTotp(account.totpSecret)
      : null;
    await requireJourneyStack(apiUrl, fetchImpl);
    return fetchImpl(`${apiUrl.replace(TRAILING_SLASH, "")}/auth/sessions`, {
      method: "POST",
      // A redirect would carry the credentials to an API nobody checked.
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: account.email,
        password: account.password,
        totp_code: totpCode,
        client_type: "web",
      }),
    });
  }, wait);
  if (!response.ok) {
    throw new Error(
      `API sign-in for the e2e account failed with status ${response.status}.`
    );
  }
  const body = (await response.json()) as {
    session_token?: string;
    session_expires_at?: string;
  };
  if (!(body.session_token && body.session_expires_at)) {
    throw new Error("API sign-in answered without a session.");
  }
  return {
    sessionToken: body.session_token,
    expiresAt: body.session_expires_at,
  };
}

export async function writeStorageState(
  file: string,
  state: StorageStateFile
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(state), { mode: 0o600 });
}
