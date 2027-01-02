import type { AdminPersonOrganisation } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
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

const PERSON_NOT_IN_ROLE =
  "Your role does not show this person. A superuser can open it.";
const REST_NOT_IN_ROLE =
  "Your role does not show everything about this person. A superuser can see the rest.";

/** To a limited administrator a refusal is no fault: signing in again changes nothing. */
function isNotAllowed(message: string, isSuperuser: boolean): boolean {
  return !isSuperuser && message === SIGN_IN_AGAIN_MESSAGE;
}

/** One read that may fail on its own. API refusals become a message for that section. */
async function section<T>(
  work: Promise<T>,
  isSuperuser: boolean
): Promise<Section<T>> {
  try {
    return { ok: true, value: await work };
  } catch (error) {
    const message = unreadable(error, "admin-people");
    return {
      message,
      notAllowed: isNotAllowed(message, isSuperuser),
      ok: false,
    };
  }
}

function Unavailable({ message }: { message: string }) {
  return (
    <p className="text-destructive text-sm" role="alert">
      {message}
    </p>
  );
}

function NotAllowed({ message }: { message: string }) {
  return <p className="text-muted-foreground text-sm">{message}</p>;
}

/** A section the role does not show is left out; one sentence at the end says so. */
function isShown(part: Section<unknown>): boolean {
  return part.ok || !part.notAllowed;
}

function PersonSection<T>({
  children,
  id,
  part,
  title,
}: {
  children: (value: T) => ReactNode;
  id: string;
  part: Section<T>;
  title: string;
}) {
  if (!isShown(part)) return null;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 className="text-lg font-semibold" id={id}>
        {title}
      </h2>
      {part.ok ? children(part.value) : <Unavailable message={part.message} />}
    </section>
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

function FirstHrAdministrator({
  user,
  viewer,
}: {
  user: Awaited<ReturnType<typeof getUser>>;
  viewer: string;
}) {
  const appointmentProblem =
    viewer === user.id ? "You cannot appoint yourself." : undefined;
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">First HR administrator</h2>
      {appointmentProblem || !user.is_active ? (
        <p>{appointmentProblem ?? "This account is closed or inactive."}</p>
      ) : (
        <Link
          className="inline-flex min-h-11 items-center underline"
          href={`/people/${user.id}/first-hr-admin` as Route}
        >
          Choose an organisation
        </Link>
      )}
    </section>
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
    const message = unreadable(error, "admin-people");
    return isNotAllowed(message, gate.isSuperuser) ? (
      <NotAllowed message={PERSON_NOT_IN_ROLE} />
    ) : (
      <Unavailable message={message} />
    );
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
      {gate.isSuperuser ? (
        <FirstHrAdministrator user={user} viewer={gate.userId} />
      ) : null}

      <PersonSection id="orgs-heading" part={listing} title="Organisations">
        {(person) => (
          <OrganisationList organisations={person?.organisations ?? []} />
        )}
      </PersonSection>

      <PersonSection id="roles-heading" part={roles} title="Console roles">
        {({ data }) => (
          <PersonRoles
            assignedRoleIds={assignedRoleIds}
            heldNames={row ? new Set(row.role_names) : undefined}
            roles={data}
            userId={id}
          />
        )}
      </PersonSection>

      <PersonSection
        id="assign-heading"
        part={assignments}
        title="Organisation roles"
      >
        {({ data }) => (
          <PersonAssignments
            assignments={data}
            organisationNames={organisationNames}
            roleNames={roleNames}
            userId={id}
          />
        )}
      </PersonSection>

      {[listing, roles, assignments].every(isShown) ? null : (
        <NotAllowed message={REST_NOT_IN_ROLE} />
      )}
    </>
  );
}
