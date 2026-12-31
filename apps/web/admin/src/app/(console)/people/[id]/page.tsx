import type { AdminPersonOrganisation } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import {
  PersonAssignments,
  PersonRoles,
} from "@/components/people/person-panels";
import { RestoreAccount } from "@/components/people/restore-account";
import { StaffOnly } from "@/components/staff-only";
import { StepUpPrompt } from "@/components/step-up-prompt";
import {
  getUser,
  listPeople,
  listRoleAssignments,
  listRoles,
} from "@/lib/roles-api";
import { unreadable } from "@/lib/roles-errors";
import { isUuid, roleNoticeFor, SIGN_IN_AGAIN_MESSAGE } from "@/lib/roles-form";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Person" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

type Section<T> =
  | { ok: true; value: T }
  | { message: string; notAllowed: boolean; ok: false };

const NOT_IN_YOUR_ROLE =
  "Your role does not show this section. A superuser can open it.";

/**
 * One read that may fail on its own. API refusals become a message for that section. To
 * a limited administrator a refusal is no fault: signing in again would change nothing.
 */
async function section<T>(
  work: Promise<T>,
  isSuperuser: boolean
): Promise<Section<T>> {
  try {
    return { ok: true, value: await work };
  } catch (error) {
    const message = unreadable(error, "admin-people");
    const notAllowed = !isSuperuser && message === SIGN_IN_AGAIN_MESSAGE;
    return {
      message: notAllowed ? NOT_IN_YOUR_ROLE : message,
      notAllowed,
      ok: false,
    };
  }
}

function Unavailable({
  message,
  notAllowed = false,
}: {
  message: string;
  notAllowed?: boolean;
}) {
  if (notAllowed) {
    return <p className="text-muted-foreground text-sm">{message}</p>;
  }
  return (
    <p className="text-destructive text-sm" role="alert">
      {message}
    </p>
  );
}

function OrganisationList({
  organisations,
}: {
  organisations: AdminPersonOrganisation[];
}) {
  if (organisations.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        Not a member of any organisation.
      </p>
    );
  }
  return (
    <ul className="space-y-1 text-sm">
      {organisations.map((org) => (
        <li key={org.organisation_id}>
          {org.name}: {org.membership_role} ({org.membership_status})
        </li>
      ))}
    </ul>
  );
}

function statusOf(user: {
  closed_until?: string | null;
  is_active: boolean;
  registration_pending: boolean;
}) {
  if (!user.is_active) {
    return user.closed_until ? "Deleted by its owner" : "Inactive";
  }
  return user.registration_pending ? "Pending approval" : "Active";
}

function ClosedAccount({
  canRestore,
  user,
}: {
  canRestore: boolean;
  user: Awaited<ReturnType<typeof getUser>>;
}) {
  if (user.is_active || !user.closed_until || !user.closure_id) return null;
  if (!canRestore) {
    return (
      <p className="max-w-2xl rounded-md border p-4 text-sm">
        The owner deleted this account. A superuser can restore it until it is
        erased.
      </p>
    );
  }
  return (
    <RestoreAccount
      closedUntil={user.closed_until}
      closureId={user.closure_id}
      email={user.email}
      userId={user.id}
    />
  );
}

export default async function PersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const gate = await requireGate(`/people/${id}`);
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  if (!isUuid(id)) notFound();
  const token = gate.accessToken;

  let user: Awaited<ReturnType<typeof getUser>>;
  try {
    user = await getUser(token, id);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 404) notFound();
    return <Unavailable message={unreadable(error, "admin-people")} />;
  }

  const [roles, assignments, listing] = await Promise.all([
    section(listRoles(token), gate.isSuperuser),
    section(listRoleAssignments(token, id), gate.isSuperuser),
    section(
      listPeople(token, { page: 1, search: user.email, size: 50 }).then(
        (page) =>
          page.data.find(
            (row) => row.email.toLowerCase() === user.email.toLowerCase()
          ) ?? null
      ),
      gate.isSuperuser
    ),
  ]);
  const noticeCode = one((await searchParams).notice);
  const notice = roleNoticeFor(noticeCode);
  const row = listing.ok ? listing.value : null;
  const roleNames = roles.ok
    ? new Map(roles.value.data.map((role) => [role.id, role.name]))
    : new Map<string, string>();
  const organisationNames = new Map(
    (row?.organisations ?? []).map((org) => [org.organisation_id, org.name])
  );
  // Roles a live organisation assignment holds. Those are not changed as plain links.
  const assignedRoleIds = new Set(
    assignments.ok
      ? assignments.value.data
          .filter((assignment) => assignment.is_effective)
          .map((assignment) => assignment.role_id)
      : []
  );

  return (
    <>
      <PageHeader
        description={
          <Link className="underline" href="/people">
            Back to people
          </Link>
        }
        title={user.full_name || user.email}
      />
      <p className="text-sm">
        {user.email} · {statusOf(user)}
        {user.is_superuser ? " · Superuser" : ""}
      </p>
      <StepUpPrompt code={noticeCode} />
      {notice ? (
        <p className="text-sm" role="status">
          {notice}
        </p>
      ) : null}

      <ClosedAccount canRestore={gate.isSuperuser} user={user} />

      <section aria-labelledby="orgs-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="orgs-heading">
          Organisations
        </h2>
        {listing.ok ? (
          <OrganisationList organisations={row?.organisations ?? []} />
        ) : (
          <Unavailable
            message={listing.message}
            notAllowed={listing.notAllowed}
          />
        )}
      </section>

      <section aria-labelledby="roles-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="roles-heading">
          Console roles
        </h2>
        {roles.ok ? (
          <PersonRoles
            assignedRoleIds={assignedRoleIds}
            heldNames={row ? new Set(row.role_names) : undefined}
            roles={roles.value.data}
            userId={id}
          />
        ) : (
          <Unavailable message={roles.message} notAllowed={roles.notAllowed} />
        )}
      </section>

      <section aria-labelledby="assign-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="assign-heading">
          Organisation roles
        </h2>
        {assignments.ok ? (
          <PersonAssignments
            assignments={assignments.value.data}
            organisationNames={organisationNames}
            roleNames={roleNames}
            userId={id}
          />
        ) : (
          <Unavailable
            message={assignments.message}
            notAllowed={assignments.notAllowed}
          />
        )}
      </section>
    </>
  );
}
