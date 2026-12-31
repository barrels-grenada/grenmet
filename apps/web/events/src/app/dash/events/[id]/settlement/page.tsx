import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DashShell } from "@/components/dash/dash-shell";
import { NoOrganiserAccess } from "@/components/dash/no-organiser-access";
import { SettlementReport } from "@/components/dash/settlement-report";
import { getManagedOrganiser, getSettlement } from "@/data/events-api";
import { requireViewer } from "@/data/viewer";
import { shellEventOf } from "@/lib/dash-navigation";
import { formatEventDate } from "@/lib/datetime";

/** Settlement is live and per-organiser; never prerender it. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Settlement" };

export default async function SettlementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const viewer = await requireViewer(`/dash/events/${id}/settlement`);
  const managed = await getManagedOrganiser();
  if (!managed) {
    return <NoOrganiserAccess />;
  }
  const report = await getSettlement(id);
  if (!report) {
    notFound();
  }
  const listing = managed.listings.find((candidate) => candidate.id === id);

  return (
    <DashShell
      currentOrganiser={managed.organiser.slug}
      event={listing ? shellEventOf(listing) : null}
      eventName={report.title}
      organisers={managed.organisers}
      viewerAccount={viewer.accountId}
      viewerName={viewer.name}
    >
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Link
              className="text-caption text-muted-foreground hover:underline"
              href={`/dash/events/${id}`}
            >
              ← {report.title}
            </Link>
            <h1 className="font-display text-heading-base mt-1 font-semibold">
              Settlement
            </h1>
            <p className="text-body text-muted-foreground">
              {formatEventDate(report.startsAt)}
            </p>
          </div>
          <a
            className={cn(buttonVariants({ variant: "outline" }))}
            download
            href={`/dash/events/${id}/settlement/csv`}
          >
            <Download data-icon="inline-start" />
            Export CSV
          </a>
        </div>
        <SettlementReport report={report} />
      </div>
    </DashShell>
  );
}
