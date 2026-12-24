import "server-only";

import { getPicture, listMyMemberships, OpsApiError } from "@/lib/api";
import { loadPublicWarnings } from "@/lib/load-public-warnings";
import { findMembership } from "@/lib/organisations";
import type { ScreenPicture } from "@/lib/picture";

export type PictureLoad =
  | { kind: "ok"; picture: ScreenPicture; organisationName: string }
  | { kind: "signed-out" }
  | { kind: "not-found" }
  | { kind: "no-access" }
  | { kind: "unavailable" };

/**
 * The picture for the organisation at `/<slug>`, for the page and the polling
 * route alike. "not-found" covers an organisation the person does not belong to,
 * so the address never confirms that a slug exists. "no-access" is the API's 403:
 * the organisation has no `opspicture` entitlement or the person lacks
 * `opspicture.read`. The public warnings come along in the same answer, so that one
 * poll refreshes both; when they cannot be read, the picture still comes.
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
    const [picture, publicWarnings] = await Promise.all([
      getPicture(accessToken, membership.organisation.id),
      loadPublicWarnings(),
    ]);
    return {
      kind: "ok",
      picture: { ...picture, public_warnings: publicWarnings },
      organisationName: membership.organisation.name,
    };
  } catch (error) {
    if (error instanceof OpsApiError) {
      if (error.status === 401) return { kind: "signed-out" };
      if (error.status === 403) return { kind: "no-access" };
    }
    return { kind: "unavailable" };
  }
}
