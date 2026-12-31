import type { HrMeOrganisationPublic } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { APPROVAL_KEY } from "@/lib/approval-shared";
import { loadMyPermissionKeys } from "@/lib/hr-access";

/**
 * The shared opening of the approval pages: sign-in, the slug, then the person's keys.
 * It fails closed: without one of `needed`, or when the keys cannot be read, `page` is
 * the finished page and nothing else is read.
 */
export async function openApprovals(
  orgSlug: string,
  path: string,
  title: string,
  needed: readonly string[] = [APPROVAL_KEY]
): Promise<
  | { ready: false; page: ReactNode }
  | {
      ready: true;
      accessToken: string;
      account: string;
      keys: ReadonlySet<string>;
      organisation: HrMeOrganisationPublic;
      organisations: HrMeOrganisationPublic[];
    }
> {
  const gate = await openMyScreen(orgSlug, path);
  if (!gate.ready) {
    return gate;
  }
  const access = await loadMyPermissionKeys(gate.accessToken);
  if (access.ok && needed.some((key) => access.keys.has(key))) {
    return { ...gate, keys: access.keys };
  }
  return {
    page: (
      <OrganisationPage account={gate.account}>
        <MyScreenHeader
          count={gate.organisations.length}
          organisationName={gate.organisation.name}
          title={title}
        />
        {access.ok ? (
          <p className="text-muted-foreground">
            Your Barrels HR access does not include approving requests.
          </p>
        ) : (
          <p className="text-muted-foreground" role="alert">
            We could not check your access just now. Refresh the page to try
            again.
          </p>
        )}
      </OrganisationPage>
    ),
    ready: false,
  };
}
