import type { Metadata } from "next";
import { z } from "zod";
import { JobRolesSwitch } from "@/components/hr/setup/job-roles-switch";
import { SecurityUrlProvider } from "@/components/users/security-url";
import { SignalCmsProvider } from "@/components/users/signal-cms";
import { UsersManager } from "@/components/users/users-manager";
import { getAuthAppUrl } from "@/lib/auth-config";
import { switchedOn } from "@/lib/switched-on";

const CMS_SIGNAL = "cms-signal";

export const metadata: Metadata = {
  title: "Users",
  description:
    "Manage staff accounts: onboarding, roles, and account access for the Grenada Meteorological Service",
};

export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ approve?: string | string[] }>;
}) {
  const on = await switchedOn(["job-roles", CMS_SIGNAL]);
  const { approve } = await searchParams;
  const approvalUserId =
    approve === undefined
      ? undefined
      : (z.uuid().safeParse(approve).data ?? "");
  return (
    <SecurityUrlProvider url={new URL("/security", getAuthAppUrl()).toString()}>
      <JobRolesSwitch on={on.has("job-roles")}>
        <SignalCmsProvider isOn={on.has(CMS_SIGNAL)}>
          <UsersManager approvalUserId={approvalUserId} />
        </SignalCmsProvider>
      </JobRolesSwitch>
    </SecurityUrlProvider>
  );
}
