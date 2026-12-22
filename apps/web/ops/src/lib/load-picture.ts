import "server-only";

import type { OpsPicture } from "@barrelsgd/api-client";
import { getPicture, listMyMemberships, OpsApiError } from "@/lib/api";
import { accessMessage, findMembership } from "@/lib/organisations";

export type PictureLoad =
  | { kind: "ok"; picture: OpsPicture; organisationName: string }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access"; message: string }
  | { kind: "unavailable" };

/**
 * The picture for the organisation at `/<slug>`, for the page and the polling
 * route alike. "not-found" covers an organisation the person does not belong to,
 * so the address never confirms that a slug exists. "no-access" is the API's 403:
 * the organisation has no `opspicture` entitlement or the person lacks
 * `opspicture.read`.
 */
export async function loadPicture(
  accessToken: string,
  slug: string
): Promise<PictureLoad> {
  try {
    const membership = findMembership(
      await listMyMemberships(accessToken),
      slug
    );
    if (!membership) return { kind: "not-found" };
    const picture = await getPicture(accessToken, membership.organisation.id);
    return {
      kind: "ok",
      picture,
      organisationName: membership.organisation.name,
    };
  } catch (error) {
    if (error instanceof OpsApiError) {
      if (error.status === 401) return { kind: "signed-out" };
      if (error.status === 403) {
        return {
          kind: "no-access",
          message: accessMessage("The operations picture", error.detail),
        };
      }
    }
    return { kind: "unavailable" };
  }
}
