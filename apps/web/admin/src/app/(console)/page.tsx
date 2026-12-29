import { EmptyState } from "@barrelsgd/admin-kit/components/empty-state";
import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { Metadata } from "next";
import {
  AuditPanel,
  BillingPanel,
  DecisionsPanel,
  StatusTiles,
} from "@/components/dashboard-panels";
import { PasskeyStepUpReturn } from "@/components/passkey-step-up-return";
import { StaffOnly } from "@/components/staff-only";
import { loadDashboard } from "@/lib/dashboard-data";
import { env } from "@/lib/env";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const gate = await requireGate("/");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;

  const { audit, billing, decisions, status } = await loadDashboard(gate);
  const nothingToShow = [status, decisions, audit, billing].every(
    (section) => section.kind === "hidden"
  );
  const release = env.NEXT_PUBLIC_RELEASE.trim();

  return (
    <>
      <PageHeader
        description={`What this console shows you, read from the API. Nothing here changes anything. ${
          release ? `Release ${release}.` : "Release not set."
        }`}
        title="Overview"
      />
      <PasskeyStepUpReturn />
      {status.kind === "ready" ? <StatusTiles tiles={status.value} /> : null}
      {decisions.kind === "hidden" && audit.kind === "hidden" ? null : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          {decisions.kind === "hidden" ? null : (
            <div
              className={
                audit.kind === "hidden" ? "lg:col-span-3" : "lg:col-span-2"
              }
            >
              <DecisionsPanel section={decisions} />
            </div>
          )}
          {audit.kind === "hidden" ? null : (
            <div className={decisions.kind === "hidden" ? "lg:col-span-3" : ""}>
              <AuditPanel section={audit} />
            </div>
          )}
        </div>
      )}
      {billing.kind === "hidden" ? null : <BillingPanel section={billing} />}
      {nothingToShow ? (
        <EmptyState
          description="Your access covers the sections in the sidebar, which have no summary here."
          title="Choose a section from the sidebar."
        />
      ) : null}
    </>
  );
}
