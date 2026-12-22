import type { ClimateIndices } from "@barrelsgd/api-client";
import { Measure } from "@/components/measure";
import type { Metric } from "@/lib/climate-metrics";
import { metricValue } from "@/lib/climate-metrics";

/** The plain name with its Climpact code; any figure follows the units switch. */
export function MetricTitle({ metric }: { metric: Metric }) {
  return (
    <>
      {metric.label.map((part) =>
        typeof part === "string" ? (
          part
        ) : (
          <Measure key={part.low} measure={part} />
        )
      )}
      {`, ${metric.code}`}
      {metric.quantity ? null : " (days)"}
    </>
  );
}

/** One figure in the visitor's units, or the words that replace it. */
export function MetricFigure({
  indices,
  metric,
}: {
  indices: ClimateIndices;
  metric: Metric;
}) {
  const value = metricValue(metric, indices);
  if (value.kind === "words") return value.words;
  return (
    <>
      {value.measure ? <Measure measure={value.measure} /> : value.count}
      {value.note}
    </>
  );
}
