import { paginatedResponseUserPublicSchema } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { GovernancePage } from "@/components/roles/governance-page";
import { adminConsoleHref } from "@/lib/admin-console-link";
import { mayOpen } from "@/lib/may-open";

export const metadata: Metadata = {
  title: "Organisation settings",
  description:
    "Organisation, workflow and permission-set settings; roles and access reviews moved to the Barrels admin console",
};

export default async function RolesPage() {
  const host = (await headers()).get("host");
  const staffAccounts = await mayOpen(
    "/auth/users?page=1&size=1",
    paginatedResponseUserPublicSchema,
    "staff-accounts-access"
  );
  return (
    <GovernancePage
      accessReviewsHref={adminConsoleHref(host, "/access-reviews")}
      rolesHref={adminConsoleHref(host, "/roles")}
      staffAccounts={staffAccounts}
    />
  );
}
