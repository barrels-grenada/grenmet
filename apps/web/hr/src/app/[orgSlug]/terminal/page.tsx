import type { TerminalPunchPublic } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  DecideAgainForm,
  LinkDeviceForm,
  RemoveLinkForm,
} from "@/components/terminal-forms";
import { env } from "@/env";
import { portalHref } from "@/lib/advanced-links";
import { loadRosterDepartments } from "@/lib/hr-roster";
import {
  loadTerminalMembers,
  loadTerminalPunches,
  loadTerminalUsers,
} from "@/lib/hr-terminal";
import {
  ATTENTION_HELP,
  ATTENTION_OUTCOMES,
  ATTENTION_PAGE_SIZE,
  kindLabel,
  OUTCOME_LABELS,
  pickOffset,
  pickOutcome,
  punchTime,
} from "@/lib/terminal-format";

export const metadata: Metadata = {
  title: "Terminal punches",
};

export const dynamic = "force-dynamic";

interface TerminalProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    department?: string;
    offset?: string;
    outcome?: string;
  }>;
}

function href(slug: string, params: Record<string, string | undefined>): Route {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      query.set(key, value);
    }
  }
  const text = query.toString();
  return `/${slug}/terminal${text ? `?${text}` : ""}` as Route;
}

/**
 * Terminal punches at `/<orgSlug>/terminal` (#3793): the punches an import
 * could not place, Decide again, and the device IDs linked to staff. Only the
 * device ID and the punch time are stored, never fingerprints. FastAPI checks
 * `roster.manage` in the department on every call. Uploading an export stays
 * in the staff portal. Works with scripts off.
 */
export default async function TerminalPage({
  params,
  searchParams,
}: TerminalProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "terminal");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const header = (
    <MyScreenHeader
      count={organisations.length}
      organisationName={organisation.name}
      title="Terminal punches"
    >
      <p className="text-muted-foreground text-sm">
        Fingerprint and fob terminal scans that need attention, and the terminal
        user IDs linked to staff.
      </p>
    </MyScreenHeader>
  );
  const departments = await loadRosterDepartments(accessToken, organisation.id);
  if (!departments.ok) {
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <p
          className="text-muted-foreground"
          role={departments.reason === "unavailable" ? "alert" : undefined}
        >
          {departments.reason === "unavailable"
            ? "We could not load the departments just now. Refresh the page to try again."
            : "You do not manage terminal punches. Ask someone with roster management in your department."}
        </p>
      </OrganisationPage>
    );
  }
  const list = departments.value;
  const department = list.find((d) => d.id === query.department) ?? list.at(0);
  if (!department) {
    return (
      <OrganisationPage account={gate.account}>
        {header}
        <p className="text-muted-foreground">
          No departments yet. Add one in HR setup first.
        </p>
      </OrganisationPage>
    );
  }
  const outcome = pickOutcome(query.outcome);
  const offset = pickOffset(query.offset);
  const [punches, users, members] = await Promise.all([
    loadTerminalPunches(accessToken, department.id, outcome, offset),
    loadTerminalUsers(accessToken, department.id),
    loadTerminalMembers(accessToken, department.id),
  ]);
  const portal = portalHref(env.GAA_ADMIN_APP_URL, "/hr/terminal");
  const slug = organisation.slug;
  return (
    <OrganisationPage account={gate.account}>
      {header}
      <form
        action={`/${slug}/terminal`}
        className="flex flex-wrap items-end gap-3"
        method="get"
      >
        <label>
          Department
          <select
            className="border-input bg-background block rounded-md border p-2 text-sm"
            defaultValue={department.id}
            name="department"
          >
            {list.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <button
          className="bg-primary text-primary-foreground inline-flex min-h-11 items-center rounded-md px-4 text-sm font-medium"
          type="submit"
        >
          Show department
        </button>
      </form>
      <section aria-labelledby="terminal-upload-heading" className="space-y-2">
        <h2 className="text-lg font-semibold" id="terminal-upload-heading">
          Upload an export
        </h2>
        <p className="text-muted-foreground text-sm">
          Importing a terminal export file stays in the staff portal for now.
          {portal ? (
            <>
              {" "}
              <a className="underline underline-offset-4" href={portal}>
                Open terminal punches in the staff portal
              </a>
            </>
          ) : null}
        </p>
      </section>
      <Attention
        departmentId={department.id}
        offset={offset}
        outcome={outcome}
        punches={punches}
        slug={slug}
      />
      <section aria-labelledby="terminal-users-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="terminal-users-heading">
          Terminal users
        </h2>
        <p className="text-muted-foreground text-sm">
          Link the user ID each person has on the terminal to their staff
          record. Only the ID is stored, never fingerprints. One ID per person
          in this department.
        </p>
        {members.ok ? (
          <LinkDeviceForm
            departmentId={department.id}
            members={members.value.map((member) => ({
              userId: member.user_id,
              label: `${member.full_name} (${member.username})`,
            }))}
            orgSlug={slug}
          />
        ) : (
          <p className="text-muted-foreground text-sm" role="alert">
            {members.reason === "not-granted"
              ? "You cannot link device IDs in this department."
              : "We could not load the department's staff just now. Refresh the page to try again."}
          </p>
        )}
        <UserList departmentId={department.id} slug={slug} users={users} />
      </section>
    </OrganisationPage>
  );
}

function Attention({
  departmentId,
  offset,
  outcome,
  punches,
  slug,
}: {
  departmentId: string;
  offset: number;
  outcome: ReturnType<typeof pickOutcome>;
  punches: Awaited<ReturnType<typeof loadTerminalPunches>>;
  slug: string;
}) {
  const base = { department: departmentId, outcome };
  return (
    <section aria-labelledby="terminal-attention-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="terminal-attention-heading">
        Punches that need attention
      </h2>
      <p className="text-muted-foreground text-sm">
        Oldest first. After you link a device ID, fix the roster or get the
        right permission, press Decide again: every punch listed here is decided
        again.
      </p>
      <DecideAgainForm departmentId={departmentId} orgSlug={slug} />
      <nav aria-label="Outcome filter" className="flex flex-wrap gap-2">
        {[undefined, ...ATTENTION_OUTCOMES].map((value) => (
          <Link
            aria-current={value === outcome ? "true" : undefined}
            className="border-input aria-[current=true]:bg-muted inline-flex min-h-11 items-center rounded-md border px-3 text-sm"
            href={href(slug, { department: departmentId, outcome: value })}
            key={value ?? "all"}
          >
            {value ? OUTCOME_LABELS[value] : "All that need attention"}
          </Link>
        ))}
      </nav>
      {outcome ? (
        <p className="text-muted-foreground text-sm">
          {ATTENTION_HELP[outcome]}
        </p>
      ) : null}
      {punches.ok ? (
        <PunchList
          base={base}
          count={punches.value.count}
          offset={offset}
          outcome={outcome}
          punches={punches.value.data}
          slug={slug}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          {punches.reason === "not-granted"
            ? "You cannot see terminal punches for this department. You need roster management in it."
            : "We could not load the terminal punches just now. Refresh the page to try again."}
        </p>
      )}
    </section>
  );
}

function PunchList({
  base,
  count,
  offset,
  outcome,
  punches,
  slug,
}: {
  base: { department: string; outcome: string | undefined };
  count: number;
  offset: number;
  outcome: ReturnType<typeof pickOutcome>;
  punches: TerminalPunchPublic[];
  slug: string;
}) {
  if (punches.length === 0) {
    return (
      <p className="text-muted-foreground">
        {outcome
          ? `No punches with the outcome “${OUTCOME_LABELS[outcome]}”.`
          : "Nothing needs attention. Every imported punch was recorded or ignored as a repeat."}
      </p>
    );
  }
  const previous = Math.max(0, offset - ATTENTION_PAGE_SIZE);
  return (
    <>
      <ul className="divide-border divide-y rounded-lg border">
        {punches.map((punch) => (
          <li className="space-y-0.5 px-4 py-3 text-sm" key={punch.id}>
            <p className="font-medium">
              {punch.employee_name ?? "Not linked"} ·{" "}
              {punchTime(punch.punched_at)}
            </p>
            <p className="text-muted-foreground">
              Device ID{" "}
              <span className="font-mono">{punch.device_user_id}</span> ·{" "}
              {punch.terminal} · {kindLabel(punch)} ·{" "}
              {OUTCOME_LABELS[punch.outcome]}
            </p>
            {punch.detail ? (
              <p className="text-muted-foreground break-words">
                {punch.detail}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {count > ATTENTION_PAGE_SIZE || offset > 0 ? (
        <nav
          aria-label="Punch pages"
          className="flex items-center gap-4 text-sm"
        >
          {offset > 0 ? (
            <Link
              className="inline-flex min-h-11 items-center underline underline-offset-4"
              href={href(slug, {
                ...base,
                offset: previous > 0 ? String(previous) : undefined,
              })}
            >
              Previous punches
            </Link>
          ) : null}
          <span className="tabular-nums">
            {offset + 1}–{Math.min(offset + ATTENTION_PAGE_SIZE, count)} of{" "}
            {count}
          </span>
          {offset + ATTENTION_PAGE_SIZE < count ? (
            <Link
              className="inline-flex min-h-11 items-center underline underline-offset-4"
              href={href(slug, {
                ...base,
                offset: String(offset + ATTENTION_PAGE_SIZE),
              })}
            >
              Next punches
            </Link>
          ) : null}
        </nav>
      ) : null}
    </>
  );
}

function UserList({
  departmentId,
  slug,
  users,
}: {
  departmentId: string;
  slug: string;
  users: Awaited<ReturnType<typeof loadTerminalUsers>>;
}) {
  if (!users.ok) {
    return (
      <p className="text-muted-foreground" role="alert">
        {users.reason === "not-granted"
          ? "You cannot see terminal users for this department. You need roster management in it."
          : "We could not load the terminal users just now. Refresh the page to try again."}
      </p>
    );
  }
  if (users.value.data.length === 0) {
    return (
      <p className="text-muted-foreground">
        No device IDs linked yet. Link each person&apos;s terminal user ID above
        so their scans count as attendance.
      </p>
    );
  }
  return (
    <ul className="divide-border divide-y rounded-lg border">
      {users.value.data.map((user) => (
        <li
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
          key={user.id}
        >
          <span>
            <span className="font-mono">{user.device_user_id}</span>
            {" · "}
            {user.employee_name}
          </span>
          <RemoveLinkForm
            departmentId={departmentId}
            deviceUserId={user.device_user_id}
            employeeName={user.employee_name}
            orgSlug={slug}
            terminalUserId={user.id}
          />
        </li>
      ))}
    </ul>
  );
}
