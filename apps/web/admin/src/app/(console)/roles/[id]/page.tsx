import { isAuthApiError } from "@barrelsgd/auth";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { RoleDeleteForm, RoleEditForm } from "@/components/roles/role-forms";
import { RoleHolders } from "@/components/roles/role-holders";
import { StaffOnly } from "@/components/staff-only";
import { StepUpPrompt } from "@/components/step-up-prompt";
import { readRole } from "@/lib/roles-api";
import { unreadable } from "@/lib/roles-errors";
import { isUuid, roleNoticeFor } from "@/lib/roles-form";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Role" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

export default async function RolePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { id } = await params;
  const gate = await requireGate(`/roles/${id}`);
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  if (!isUuid(id)) notFound();

  let role: Awaited<ReturnType<typeof readRole>>;
  try {
    role = await readRole(gate.accessToken, id);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 404) notFound();
    return (
      <p className="text-destructive text-sm" role="alert">
        {unreadable(error, "admin-roles")}
      </p>
    );
  }
  const noticeCode = one((await searchParams).notice);
  const notice = roleNoticeFor(noticeCode);

  return (
    <>
      <PageHeader
        description={
          <Link className="underline" href="/roles">
            Back to roles
          </Link>
        }
        title={role.name}
      />
      <StepUpPrompt code={noticeCode} />
      {notice ? (
        <p className="text-sm" role="status">
          {notice}
        </p>
      ) : null}

      <section aria-labelledby="details-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="details-heading">
          Permissions
        </h2>
        <p className="text-muted-foreground text-sm">
          {role.description || "No description."}
        </p>
        {role.permission_keys.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            This role grants no permissions.
          </p>
        ) : (
          <ul className="list-inside list-disc font-mono text-sm">
            {role.permission_keys.map((key) => (
              <li key={key}>{key}</li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="holders-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="holders-heading">
          Holders
        </h2>
        <RoleHolders holderCount={role.holder_count} roleId={role.id} />
      </section>

      <section aria-labelledby="edit-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="edit-heading">
          Edit
        </h2>
        <RoleEditForm
          initial={{ description: role.description ?? "", name: role.name }}
          roleId={role.id}
        />
      </section>

      <section aria-labelledby="delete-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="delete-heading">
          Delete
        </h2>
        <details className="rounded-md border p-4">
          <summary className="cursor-pointer text-sm font-medium">
            Delete this role
          </summary>
          <div className="mt-4">
            <RoleDeleteForm roleId={role.id} />
          </div>
        </details>
      </section>
    </>
  );
}
