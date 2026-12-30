import type { Metadata } from "next";
import Link from "next/link";
import { AccountPage } from "@/components/account-page";
import { textLinkClass } from "@/components/form-styles";
import { JoinRequestsTo, MyJoinRequests } from "@/components/join-requests";
import {
  SettingsRow,
  SettingsSection,
  StatusBadge,
} from "@/components/settings-rows";
import { listMyOrganisations } from "@/lib/account-organisations";
import { listJoinRequestsTo, listMyJoinRequests } from "@/lib/join-requests";
import { canManageRewards } from "@/lib/org-rewards";
import { OTHER_ACCOUNT, OTHER_ACCOUNT_NOTICE } from "@/lib/page-account";
import { readQueryParam } from "@/lib/query-param";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { listMyWork } from "@/lib/work";

export const metadata: Metadata = { title: "Organisations — Barrels" };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  [OTHER_ACCOUNT]: OTHER_ACCOUNT_NOTICE,
  answered: "That request was already answered or cancelled.",
  failed: "That didn't work. Try again.",
  joined: "You joined the organisation.",
  "no-login":
    "This business has no paid login left, so nobody can be added. Add a login first, then accept.",
  "not-allowed": "Only an owner or admin can answer requests.",
  "request-accepted": "Accepted. They are now a member and get an email.",
  "request-cancelled": "Your request was cancelled.",
  "request-declined": "Declined. They get an email.",
};

const ROLE_LABELS = {
  admin: "Admin",
  member: "Member",
  owner: "Owner",
} as const;

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Requests and work are an extra on this page: when they cannot be read, the rest still shows. */
async function orEmpty<T>(rows: Promise<T[]>): Promise<T[]> {
  try {
    return await rows;
  } catch (error) {
    reportError(error, "organisations-extras");
    return [];
  }
}

export default async function OrganisationsPage({ searchParams }: PageProps) {
  const session = await requireSession("/organisations");
  const [memberships, mine, work] = await Promise.all([
    listMyOrganisations(session.accessToken),
    orEmpty(listMyJoinRequests(session.accessToken)),
    orEmpty(listMyWork(session.accessToken)),
  ]);
  const managed = memberships.filter(
    ({ organisation, role }) =>
      role !== "member" && organisation.status === "active"
  );
  const asking = await Promise.all(
    managed.map(async ({ organisation }) => ({
      organisation,
      requests: await orEmpty(
        listJoinRequestsTo(session.accessToken, organisation.id)
      ),
    }))
  );
  // Only owners and admins of an active organisation with Rewards get the link.
  const rewardsLinks = new Set(
    (
      await Promise.all(
        memberships.map(async (membership) => {
          const manages =
            membership.role !== "member" &&
            membership.organisation.status === "active";
          return manages &&
            (await canManageRewards(
              session.accessToken,
              membership.organisation.id
            ))
            ? membership.organisation.id
            : null;
        })
      )
    ).filter((id): id is string => id !== null)
  );
  const notice = NOTICES[readQueryParam((await searchParams).notice) ?? ""];

  return (
    <AccountPage
      current="organisations"
      description="The organisations you act for. An owner or admin invites people by email; the invitation link brings you back here."
      title="Organisations"
    >
      {notice ? (
        <p className="text-muted-foreground text-sm" role="status">
          {notice}
        </p>
      ) : null}
      {asking.map(({ organisation, requests }) => (
        <JoinRequestsTo
          key={organisation.id}
          organisation={organisation}
          requests={requests}
        />
      ))}
      {work.length > 0 ? (
        <SettingsSection title="Your work">
          {work.map((place) => (
            <SettingsRow
              action={
                <Link className={textLinkClass} href="/work">
                  Where you work
                  <span className="sr-only"> at {place.organisation_name}</span>
                </Link>
              }
              description={place.department_name}
              key={place.organisation_id}
              title={place.organisation_name}
            />
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection title="Your organisations">
        {memberships.length === 0 ? (
          <p className="text-muted-foreground py-5 text-sm">
            You are not part of an organisation yet. Open the link in your
            invitation email, or ask to join one below.
          </p>
        ) : null}
        {memberships.map((membership) => (
          <SettingsRow
            action={
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {rewardsLinks.has(membership.organisation.id) ? (
                  <Link
                    className={textLinkClass}
                    href={`/organisations/${membership.organisation.id}/rewards`}
                  >
                    Manage rewards
                    <span className="sr-only">
                      {" "}
                      for {membership.organisation.name}
                    </span>
                  </Link>
                ) : null}
                {membership.role !== "member" &&
                membership.organisation.status === "active" ? (
                  <Link
                    className={textLinkClass}
                    href={`/organisations/${membership.organisation.id}/analytics`}
                  >
                    Analytics
                    <span className="sr-only">
                      {" "}
                      for {membership.organisation.name}
                    </span>
                  </Link>
                ) : null}
              </div>
            }
            description={
              membership.organisation.status === "suspended"
                ? "This organisation is suspended."
                : `Joined ${new Date(membership.joined_at).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" })}`
            }
            key={membership.membership_id}
            title={membership.organisation.name}
          >
            <div className="flex flex-wrap gap-2">
              <StatusBadge tone="neutral">
                {ROLE_LABELS[membership.role]}
              </StatusBadge>
              {membership.organisation.verified_at ? (
                <StatusBadge tone="on">Verified</StatusBadge>
              ) : null}
            </div>
            {membership.role !== "member" &&
            membership.organisation.status === "active" ? (
              <p className="text-muted-foreground text-sm">
                Code for people who want to join:{" "}
                <span className="text-foreground font-medium break-all">
                  {membership.organisation.slug}
                </span>
              </p>
            ) : null}
          </SettingsRow>
        ))}
      </SettingsSection>
      <MyJoinRequests requests={mine} />
      <p>
        <Link className={textLinkClass} href="/organisations/join">
          Ask to join an organisation
        </Link>
      </p>
    </AccountPage>
  );
}
