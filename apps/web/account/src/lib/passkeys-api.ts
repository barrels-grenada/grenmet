import "server-only";
import type { PasskeyPublic } from "@barrelsgd/api-client";
import {
  authPasskeyEligibility,
  passkeyPublicSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { z } from "zod";
import { bearerClient } from "@/lib/account-organisations";
import { getAuthConfig } from "@/lib/auth-config";

export type PasskeysRead =
  | { readonly status: "ok"; readonly passkeys: PasskeyPublic[] }
  /** The `passkeys` flag is off: the API answers 404, and the section is hidden. */
  | { readonly status: "off" }
  | { readonly status: "error"; readonly error: unknown };

const listSchema = z.array(passkeyPublicSchema);

/** The person's passkeys, read on the server with their app token. */
export async function getMyPasskeys(
  accessToken: string
): Promise<PasskeysRead> {
  try {
    const passkeys = await authApiFetch(
      getAuthConfig(),
      "/auth/passkeys",
      { parse: (payload: unknown) => listSchema.parse(payload) },
      { accessToken }
    );
    return { status: "ok", passkeys };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 404) return { status: "off" };
    return { status: "error", error };
  }
}

/**
 * What step 3 of a new member of staff offers. "no" covers the flag that is off,
 * an account the API does not let in yet and a failed read: a password and the
 * emailed codes are there for all of them.
 */
export async function mayAddPasskey(
  accessToken: string
): Promise<"has-one" | "yes" | "no"> {
  const read = await getMyPasskeys(accessToken);
  if (read.status !== "ok") return "no";
  if (read.passkeys.length > 0) return "has-one";
  try {
    const { can_register } = await authPasskeyEligibility({
      client: bearerClient(accessToken),
    }).unwrap();
    return can_register ? "yes" : "no";
  } catch {
    return "no";
  }
}
