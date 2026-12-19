import "server-only";
import type { NewsletterStatus } from "@barrelsgd/api-client";
import { newsletterStatusSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

const PATH = "/auth/users/me/newsletter";
const parser = {
  parse: (payload: unknown) => newsletterStatusSchema.parse(payload),
};

/** Where the signed-in person's own address stands on the Barrels newsletter. */
export function getNewsletter(accessToken: string): Promise<NewsletterStatus> {
  return authApiFetch(getAuthConfig(), PATH, parser, { accessToken });
}

/** Switch it on (confirmed at once: the mailbox is already proven) or off. */
export function setNewsletter(
  accessToken: string,
  optIn: boolean
): Promise<NewsletterStatus> {
  return authApiFetch(getAuthConfig(), PATH, parser, {
    accessToken,
    body: { opt_in: optIn },
    method: "PUT",
  });
}
