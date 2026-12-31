import type { Metadata } from "next";
import { Suspense } from "react";
import { ownPage } from "@/components/account-changed/own-page";
import { PageHeader } from "@/components/layout/page-header";
import { PasskeyStepUpReturn } from "@/components/passkey-step-up-return";
import { switchedOn } from "@/lib/switched-on";
import { AlertsPanel } from "./_components/alerts-panel";
import { ApprovalsPanel } from "./_components/approvals-panel";
import { DutyPanel } from "./_components/duty-panel";
import { ImageryPanel } from "./_components/imagery-panel";
import { LiveRefresh } from "./_components/live-refresh";
import { MetarPanel } from "./_components/metar-panel";
import { NextIssuesPanel } from "./_components/next-issues-panel";
import { PanelSkeleton } from "./_components/panel";
import { ShiftPanel } from "./_components/shift-panel";

// Every panel reads a live source (CAP, the METAR register, WxWatch, the HR API), so
// the page is rendered per request and streamed panel by panel.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Home",
  description: "Grenada Meteorological Service — operations dashboard",
};

/** Nothing takes the place of the panel while its switch is read, or when it is off. */
async function ShiftWhenOn() {
  if (!(await switchedOn(["met-shift-page"])).has("met-shift-page"))
    return null;
  return (
    <Suspense fallback={<PanelSkeleton rows={4} />}>
      <ShiftPanel />
    </Suspense>
  );
}

export default async function Page() {
  return ownPage(
    <div className="@container/main flex flex-col gap-4 md:gap-6">
      <PasskeyStepUpReturn />
      <PageHeader
        actions={<LiveRefresh />}
        description="Live across CAP, the product desk, WxWatch and HR."
        title="Operations"
      />

      <Suspense fallback={<PanelSkeleton rows={2} />}>
        <NextIssuesPanel />
      </Suspense>

      <Suspense fallback={null}>
        <ShiftWhenOn />
      </Suspense>

      <div className="grid grid-cols-1 gap-4 md:gap-6 lg:grid-cols-3">
        <div className="flex flex-col gap-4 md:gap-6 lg:col-span-2">
          <Suspense fallback={<PanelSkeleton rows={3} />}>
            <AlertsPanel />
          </Suspense>
          <Suspense fallback={<PanelSkeleton rows={3} />}>
            <ApprovalsPanel />
          </Suspense>
        </div>
        <div className="flex flex-col gap-4 md:gap-6">
          <Suspense fallback={<PanelSkeleton rows={2} />}>
            <MetarPanel />
          </Suspense>
          <Suspense fallback={<PanelSkeleton rows={3} />}>
            <DutyPanel />
          </Suspense>
          <Suspense fallback={<PanelSkeleton rows={2} />}>
            <ImageryPanel />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
