import "server-only";
import type { UsernameChoose, UsernameStatus } from "@barrelsgd/api-client";
import { usernameStatusSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

const USERNAME_PATH = "/auth/users/me/username";
const parser = {
  parse: (payload: unknown) => usernameStatusSchema.parse(payload),
};

/**
 * Where the signed-in person stands with their username (first choice open, one
 * fix left, or locked) and, for the first choice, free suggestions. The API
 * decides every field; this page only shows it.
 */
export function getMyUsernameStatus(
  accessToken: string
): Promise<UsernameStatus> {
  return authApiFetch(getAuthConfig(), USERNAME_PATH, parser, { accessToken });
}

/** Save the person's own username. The API checks the rules and the change limit. */
export function setMyUsername(
  accessToken: string,
  body: UsernameChoose
): Promise<UsernameStatus> {
  return authApiFetch(getAuthConfig(), USERNAME_PATH, parser, {
    accessToken,
    body,
    method: "PUT",
  });
}
