import type { Metadata } from "next";
import { PageHeader } from "@/components/layout/page-header";
import { QcLimitsForm } from "@/components/qc-limits/qc-limits-form";
import {
  QcFlagsTable,
  QcLimitsTable,
} from "@/components/qc-limits/qc-limits-table";
import { loadQcLimits } from "@/lib/qc-limits/qc-limits";

export const metadata: Metadata = {
  title: "Value-check limits",
  description: "Limits for the automatic checks on station values.",
};

export default async function QualityLimitsPage() {
  const read = await loadQcLimits();
  const header = (
    <PageHeader
      description="Range, step, stuck and spike limits per element. Checks only warn; nothing is checked until limits are set. A station row overrides the all-stations row. Stuck and spike suit temperatures (not the maximum or minimum) and pressures only; step also suits wind direction, measured round the circle. Every element takes a range."
      title="Value-check limits"
    />
  );
  if (!read.ok) {
    return (
      <div className="space-y-6">
        {header}
        <p role="alert">{read.message}</p>
      </div>
    );
  }
  const { flags, limits } = read.data;
  return (
    <div className="space-y-6">
      {header}
      <QcLimitsTable limits={limits} />
      <QcLimitsForm limits={limits} />
      <QcFlagsTable flags={flags} />
    </div>
  );
}
