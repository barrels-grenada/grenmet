import type { HrMeOrganisationPublic } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { NoAccess } from "@/components/no-access";
import {
  AllOrganisationsLink,
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requireSession } from "@/lib/session";

/**
 * The shared opening of a "my ..." screen: sign-in, then the slug check. When
 * the slug is not one of the person's organisations the finished page is
 * returned in `page` (`ready` false); otherwise the validated organisation and token.
 */
export type MyScreenGate =
  | { ready: false; page: ReactNode }
  | {
      ready: true;
      /** The person this page is read for, for `OrganisationPage`. */
      account: string;
      accessToken: string;
      organisation: HrMeOrganisationPublic;
      organisations: HrMeOrganisationPublic[];
    };

export async function openMyScreen(
  orgSlug: string,
  path: string
): Promise<MyScreenGate> {
  const session = await requireSession(`/${orgSlug}/${path}`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);

  if (access.state === "unavailable") {
    return {
      ready: false,
      page: (
        <OrganisationPage account={session.userId}>
          <p className="text-muted-foreground" role="alert">
            We could not load this organisation just now. Refresh the page to
            try again.
          </p>
        </OrganisationPage>
      ),
    };
  }
  if (access.state === "no-access") {
    return {
      ready: false,
      page: (
        <OrganisationPage account={session.userId}>
          <NoAccess account={session.userId} />
        </OrganisationPage>
      ),
    };
  }
  if (access.state === "not-granted") {
    return {
      ready: false,
      page: (
        <OrganisationPage account={session.userId}>
          <NotGrantedOrganisation count={access.organisations.length} />
        </OrganisationPage>
      ),
    };
  }
  return {
    ready: true,
    account: session.userId,
    accessToken: session.accessToken,
    organisation: access.organisation,
    organisations: access.organisations,
  };
}

/** Header shared by the "my ..." screens. */
export function MyScreenHeader({
  count,
  organisationName,
  title,
  children,
}: {
  count: number;
  organisationName: string;
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      <AllOrganisationsLink count={count} />
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm font-medium">
          {organisationName}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
          {title}
        </h1>
        {children}
      </header>
    </>
  );
}
