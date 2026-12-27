import type { Metadata } from "next";
import { JobRolesSwitch } from "@/components/hr/setup/job-roles-switch";
import { SecurityUrlProvider } from "@/components/users/security-url";
import { UsersManager } from "@/components/users/users-manager";
import { getAuthAppUrl } from "@/lib/auth-config";
import { switchedOn } from "@/lib/switched-on";

export const metadata: Metadata = {
  title: "Users",
  description:
    "Manage staff accounts: onboarding, roles, and account access for the Grenada Meteorological Service",
};

export default async function UsersPage() {
  const on = await switchedOn(["job-roles"]);
  return (
    <SecurityUrlProvider url={new URL("/security", getAuthAppUrl()).toString()}>
      <JobRolesSwitch on={on.has("job-roles")}>
        <UsersManager />
      </JobRolesSwitch>
    </SecurityUrlProvider>
  );
}
