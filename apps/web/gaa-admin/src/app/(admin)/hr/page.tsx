import type { HrDashboardPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { HrDashboard } from "@/components/hr/dashboard/hr-dashboard";
import { loadDashboard } from "@/components/hr/dashboard/load-dashboard";
import { env } from "@/lib/env";
import { hrAppHref } from "@/lib/hr-app-link";

export const metadata: Metadata = {
  title: "Human Resources",
  description:
    "Consolidated HR dashboard for the Grenada Meteorological Service — requests, roster and people in one place.",
};

export default async function HrPage() {
  // Failures propagate to (admin)/error.tsx, which reports them and offers retry.
  const data: HrDashboardPublic = await loadDashboard();
  const hrApp = hrAppHref(env.HR_APP_URL);
  return (
    <div className="space-y-4">
      {hrApp ? (
        <p className="text-sm">
          HR is moving to its own site.{" "}
          <a className="font-medium underline" href={hrApp}>
            Open the new HR site
          </a>
        </p>
      ) : null}
      <HrDashboard data={data} />
    </div>
  );
}
