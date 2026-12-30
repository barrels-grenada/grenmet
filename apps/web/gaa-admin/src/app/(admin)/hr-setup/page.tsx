import type { Metadata } from "next";
import { HrSetupTabs } from "@/components/hr/setup/hr-setup-tabs";
import { JobRolesSwitch } from "@/components/hr/setup/job-roles-switch";
import { PageHeader } from "@/components/layout/page-header";
import { switchedOn } from "@/lib/switched-on";

export const metadata: Metadata = {
  title: "HR Setup",
  description:
    "Configure employer organisations, departments, grades and staff onboarding.",
};

export default async function HrSetupPage() {
  const on = await switchedOn(["job-roles"]);
  return (
    <div className="space-y-6">
      <PageHeader
        description="Choose an organisation to manage its departments, grades and staff onboarding."
        title="HR Setup"
      />
      <JobRolesSwitch on={on.has("job-roles")}>
        <HrSetupTabs />
      </JobRolesSwitch>
    </div>
  );
}
