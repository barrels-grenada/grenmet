import "server-only";
import type { PasskeyPublic } from "@barrelsgd/api-client";
import { passkeyPublicSchema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { z } from "zod";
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
