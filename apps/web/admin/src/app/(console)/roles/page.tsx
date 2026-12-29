import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { RoleCreateForm } from "@/components/roles/role-forms";
import { RolesSection } from "@/components/roles/roles-section";
import { StaffOnly } from "@/components/staff-only";
import { StepUpPrompt } from "@/components/step-up-prompt";
import { roleNoticeFor } from "@/lib/roles-form";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Roles" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

export default async function RolesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/roles");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  const noticeCode = one((await searchParams).notice);
  const notice = roleNoticeFor(noticeCode);

  return (
    <>
      <PageHeader
        description="Roles are sets of permissions granted to people with no organisation needed. Creating, renaming and deleting a role, and granting or revoking one, need your authenticator."
        title="Roles"
      />
      <StepUpPrompt code={noticeCode} />
      {notice ? (
        <p className="text-sm" role="status">
          {notice}
        </p>
      ) : null}
      <section aria-labelledby="create-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="create-heading">
          Create a role
        </h2>
        <RoleCreateForm />
      </section>
      <section aria-labelledby="list-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="list-heading">
          All roles
        </h2>
        <Suspense
          fallback={
            <p className="text-muted-foreground text-sm">Loading roles…</p>
          }
        >
          <RolesSection accessToken={gate.accessToken} />
        </Suspense>
      </section>
    </>
  );
}
