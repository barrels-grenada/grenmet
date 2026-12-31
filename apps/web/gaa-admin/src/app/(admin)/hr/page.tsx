import type { HrDashboardPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { ownPage } from "@/components/account-changed/own-page";
import { HrDashboard } from "@/components/hr/dashboard/hr-dashboard";
import { loadDashboard } from "@/components/hr/dashboard/load-dashboard";
import { env } from "@/lib/env";
import { hrAppHref } from "@/lib/hr-app-link";

export const metadata: Metadata = {
  title: "Human Resources",
  description:
    "Approvals, requests, your next shift, leave and the team today.",
};

export default async function HrPage() {
  // Failures propagate to (admin)/error.tsx, which reports them and offers retry.
  const data: HrDashboardPublic = await loadDashboard();
  const hrApp = hrAppHref(env.HR_APP_URL);
  return ownPage(
    <div className="space-y-4">
      <HrDashboard data={data} />
      {hrApp ? (
        <p className="text-sm">
          HR is moving to its own site.{" "}
          <a className="font-medium underline" href={hrApp}>
            Open the new HR site
          </a>
        </p>
      ) : null}
    </div>
  );
}
