import type { Metadata } from "next";
import { headers } from "next/headers";
import { GovernancePage } from "@/components/roles/governance-page";
import { adminConsoleHref } from "@/lib/admin-console-link";

export const metadata: Metadata = {
  title: "Governance",
  description:
    "Organisation, workflow and permission-set settings; roles and access reviews moved to the Barrels admin console",
};

export default async function RolesPage() {
  const host = (await headers()).get("host");
  return (
    <GovernancePage
      accessReviewsHref={adminConsoleHref(host, "/access-reviews")}
      rolesHref={adminConsoleHref(host, "/roles")}
    />
  );
}
