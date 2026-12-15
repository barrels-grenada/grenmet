import "server-only";

import {
  messageSchema,
  type NewsletterStatus,
  newsletterStatusSchema,
  userPublicSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

const ME_PATH = "/auth/users/me";

/**
 * Whether the signed-in account is limited: made by entering only an email and
 * not yet verified (#3976). Any failure throws; the home then shows the usual
 * page, and the API still refuses what a limited account may not do.
 */
export async function isLimitedAccount(accessToken: string): Promise<boolean> {
  const me = await authApiFetch(
    getAuthConfig(),
    ME_PATH,
    { parse: (payload: unknown) => userPublicSchema.parse(payload) },
    { accessToken }
  );
  return me.email_limited === true;
}

export function getNewsletter(accessToken: string): Promise<NewsletterStatus> {
  return authApiFetch(
    getAuthConfig(),
    `${ME_PATH}/newsletter`,
    { parse: (payload: unknown) => newsletterStatusSchema.parse(payload) },
    { accessToken }
  );
}

export function setNewsletter(
  accessToken: string,
  optIn: boolean
): Promise<NewsletterStatus> {
  return authApiFetch(
    getAuthConfig(),
    `${ME_PATH}/newsletter`,
    { parse: (payload: unknown) => newsletterStatusSchema.parse(payload) },
    { accessToken, body: { opt_in: optIn }, method: "PUT" }
  );
}

export async function sendVerificationCode(accessToken: string): Promise<void> {
  await authApiFetch(
    getAuthConfig(),
    `${ME_PATH}/email-verification/code`,
    messageSchema,
    { accessToken, method: "POST" }
  );
}

export async function confirmVerificationCode(
  accessToken: string,
  code: string
): Promise<void> {
  await authApiFetch(
    getAuthConfig(),
    `${ME_PATH}/email-verification/confirm`,
    { parse: (payload: unknown) => userPublicSchema.parse(payload) },
    { accessToken, body: { code }, method: "POST" }
  );
}
