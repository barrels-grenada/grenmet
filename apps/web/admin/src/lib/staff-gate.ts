import "server-only";

import { staffMePublicSchema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import {
  authApiFetch,
  exchangeSessionForAccessToken,
  readSessionCookie,
} from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import {
  accessForPath,
  CONSOLE_ACCESS_KEY,
  canOpen,
} from "@/lib/console-access";

/**
 * Who is looking at the control plane, decided on the server for every request.
 *
 * Barrels staff only: an active superuser, or (while the `admin-console-roles` flag
 * is on, which is when FastAPI hands them a token at all) an active holder of the
 * console access key. Each page then shows only the sections whose key the person
 * holds. Middleware (`proxy.ts`) only checks that a cookie exists; this is the real check, and
 * FastAPI re-checks it on every call, so a stale page never grants anything.
 */
export type StaffGate =
  | { status: "signed-out" }
  | { status: "refused"; email: string; userId: string }
  | {
      status: "staff";
      accessToken: string;
      email: string;
      /** A superuser sees every section; `keys` is then empty. */
      isSuperuser: boolean;
      /** The console keys a non-superuser holds (`GET /auth/staff/me`). */
      keys: readonly string[];
      name: string;
      userId: string;
    };

interface ExchangedUser {
  email: string;
  full_name: string;
  id: string;
  is_active: boolean;
  is_superuser: boolean;
}

/** Pure decision, kept apart from I/O so the rule is unit-tested directly. */
export function decideGate(
  user: ExchangedUser,
  accessToken: string,
  keys: readonly string[] = []
): Exclude<StaffGate, { status: "signed-out" }> {
  const admitted =
    user.is_active && (user.is_superuser || keys.includes(CONSOLE_ACCESS_KEY));
  if (!admitted) {
    return { status: "refused", email: user.email, userId: user.id };
  }
  return {
    status: "staff",
    accessToken,
    email: user.email,
    isSuperuser: user.is_superuser,
    keys: user.is_superuser ? [] : keys,
    name: user.full_name || user.email,
    userId: user.id,
  };
}

/** The console keys of a non-superuser, read from FastAPI with their own token. */
async function readConsoleKeys(
  accessToken: string
): Promise<readonly string[]> {
  const me = await authApiFetch(
    getAuthConfig(),
    "/auth/staff/me",
    staffMePublicSchema,
    { accessToken }
  );
  return me.console_keys;
}

export const getStaffGate = cache(async (): Promise<StaffGate> => {
  const config = getAuthConfig();
  const sessionToken = await readSessionCookie(config);
  if (!sessionToken) return { status: "signed-out" };
  try {
    const { access_token, user } = await exchangeSessionForAccessToken(
      config,
      sessionToken
    );
    const keys =
      user.is_active && !user.is_superuser
        ? await readConsoleKeys(access_token)
        : [];
    return decideGate(user, access_token, keys);
  } catch (error) {
    // 401/403: the session ended, was revoked, or the account lost access.
    // Signing in again explains why on auth.barrels.gd.
    if (
      isAuthApiError(error) &&
      (error.status === 401 || error.status === 403)
    ) {
      return { status: "signed-out" };
    }
    throw error;
  }
});

/** The gate for one section: a person without that section's key is refused. */
export async function getSectionGate(path: string): Promise<StaffGate> {
  const gate = await getStaffGate();
  if (gate.status === "staff" && !canOpen(gate, accessForPath(path))) {
    return { status: "refused", email: gate.email, userId: gate.userId };
  }
  return gate;
}

/**
 * For pages: send signed-out visitors to sign in, hand back the gate otherwise. The
 * section's own key is checked from `returnTo`, so a holder never sees a page whose
 * key they lack (FastAPI would refuse its data anyway).
 */
export async function requireGate(
  returnTo = "/"
): Promise<Exclude<StaffGate, { status: "signed-out" }>> {
  const gate = await getSectionGate(returnTo);
  if (gate.status === "signed-out") {
    redirect(`/signin?${new URLSearchParams({ returnTo })}`);
  }
  return gate;
}
