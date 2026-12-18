import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { QmsMetricsPanel } from "@/components/qms/qms-metrics-panel";
import { cleanRange, loadQmsMetrics } from "@/lib/qms/qms-metrics";

export const metadata: Metadata = {
  title: "Quality metrics",
  description: "GMS quality targets against what the system measured.",
};

interface Props {
  searchParams: Promise<{
    end?: string | string[];
    start?: string | string[];
  }>;
}

export default async function QualityMetricsPage({ searchParams }: Props) {
  const range = cleanRange(await searchParams);
  const report = await loadQmsMetrics(range);
  return (
    <div className="space-y-5">
      <PageHeader
        description="Quality targets against what the system measured. Targets with no record behind them show why, not a guess."
        title="Quality metrics"
      />
      {/* A plain GET form: works before hydration and with scripts off. */}
      <form className="flex flex-wrap items-end gap-3 text-sm" method="get">
        <label className="space-y-1">
          <span className="block">First day (UTC)</span>
          <input
            className="rounded-md border px-2 py-1"
            defaultValue={report.start}
            name="start"
            type="date"
          />
        </label>
        <label className="space-y-1">
          <span className="block">Last day (UTC)</span>
          <input
            className="rounded-md border px-2 py-1"
            defaultValue={report.end}
            name="end"
            type="date"
          />
        </label>
        <button
          className="rounded-md border px-3 py-1 font-medium"
          type="submit"
        >
          Show
        </button>
      </form>
      <QmsMetricsPanel report={report} />
    </div>
  );
}
