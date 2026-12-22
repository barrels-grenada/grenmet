import {
  authExchangeSessionForAccessToken,
  authGetAppIdentity,
  createClient,
  ResponseError,
} from "@barrelsgd/api-client";
import type { AuthConfig } from "@barrelsgd/auth";
import { isProductionRuntime } from "../env";

export interface StaffIdentity {
  email: string;
  fastapiUserId: string;
  isSuperuser: boolean;
  permissionKeys?: string[];
  username: string;
}
// The cookie rule of `sessionTokenFrom` (@barrelsgd/auth/server), copied: the
// migration image loads this file without that package. The test holds the two
// to the same answers.
const BARE_COOKIE_READ_UNTIL = Date.UTC(2027, 0, 31);
const PAIR_SEPARATOR = /; */u;

// As Next's cookie store reads a header: names are compared exactly (only the
// spaces after `;` are removed), the last readable value wins, and a value that
// cannot be decoded is skipped.
function cookieValue(header: string | null, name: string): string | undefined {
  let value: string | undefined;
  for (const pair of header?.split(PAIR_SEPARATOR) ?? []) {
    const at = pair.indexOf("=");
    if ((at === -1 ? pair : pair.slice(0, at)) !== name) continue;
    try {
      value = at === -1 ? "true" : decodeURIComponent(pair.slice(at + 1));
    } catch {
      // Skipped, as above.
    }
  }
  return value;
}

export function sessionTokenFromHeader(
  header: string | null,
  name: string
): string | undefined {
  const host = isProductionRuntime() ? `__Host-${name}` : name;
  const current = cookieValue(header, host);
  if (current !== undefined) return current || undefined;
  if (Date.now() >= BARE_COOKIE_READ_UNTIL) return;
  return cookieValue(header, name) || undefined;
}

export async function readFastApiIdentity(
  headers: Headers,
  config: AuthConfig
): Promise<StaffIdentity | null> {
  const sessionToken = sessionTokenFromHeader(
    headers.get("cookie"),
    config.sessionCookieName
  );
  if (!sessionToken) return null;
  try {
    const anonymous = createClient({
      options: { cache: "no-store" },
      baseURL: config.authApiBaseUrl,
    });
    const session = await authExchangeSessionForAccessToken({
      client: anonymous,
      signal: AbortSignal.timeout(10_000),
      body: { session_token: sessionToken },
    }).unwrap();
    if (!session.user.is_active) return null;
    const client = createClient({
      options: { cache: "no-store" },
      baseURL: config.authApiBaseUrl,
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    const user = await authGetAppIdentity({
      client,
      path: { app: "cms" },
      signal: AbortSignal.timeout(10_000),
    }).unwrap();
    if (user.id !== session.user.id) return null;
    return {
      fastapiUserId: user.id,
      username: user.username,
      email: user.email,
      isSuperuser: Boolean(user.is_superuser),
      permissionKeys: user.permission_keys,
    };
  } catch (error) {
    if (
      error instanceof ResponseError &&
      [401, 403, 404].includes(error.status)
    )
      return null;
    throw error;
  }
}
