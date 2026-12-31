import "server-only";

import type { HrMeOrganisationPublic } from "@barrelsgd/api-client";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { NOT_CHECKED } from "@/lib/page-account";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

export function refused(message: string): SetupFormState {
  return { message, status: "error" };
}

/**
 * The opening of an action on an organisation's page: the account the page was read
 * for, then the slug against the person's own organisations. `path` is where a plain
 * post goes back to. The API decides everything else.
 */
export async function openAction(
  orgSlug: string,
  path: string,
  data: FormData,
  noAccess: string
): Promise<
  | {
      ok: true;
      accessToken: string;
      organisation: HrMeOrganisationPublic;
      /** The signed-in person. */
      userId: string;
    }
  | { ok: false; state: SetupFormState }
> {
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/${path}`,
    data
  );
  if (refusal) {
    return { ok: false, state: refused(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  if (access.state === "unavailable") {
    return { ok: false, state: refused(NOT_CHECKED) };
  }
  return access.state === "granted"
    ? {
        accessToken: session.accessToken,
        ok: true,
        organisation: access.organisation,
        userId: session.userId,
      }
    : { ok: false, state: refused(noAccess) };
}

/** One text field, trimmed; a file or a missing one is empty. */
export function formText(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}
