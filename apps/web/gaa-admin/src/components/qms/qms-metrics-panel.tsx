import type { QmsMetrics } from "@barrelsgd/api-client";

const STATUS_LABEL = {
  met: "Target met",
  not_met: "Below target",
  unmeasured: "Not measured",
} as const;

const STATUS_STYLE = {
  met: "bg-primary/10 text-primary",
  not_met: "bg-destructive/10 text-destructive",
  unmeasured: "bg-muted text-muted-foreground",
} as const;

function percent(value: number | null | undefined): string {
  return value === null || value === undefined ? "No value" : `${value}%`;
}

/**
 * Each GMS quality target beside what the system measured. A target with no
 * record behind it prints "No value" and the reason, never a guess. Plain
 * server-rendered table: the status is written out, colour is only a cue.
 */
export function QmsMetricsPanel({ report }: { report: QmsMetrics }) {
  return (
    <section aria-labelledby="qms-heading" className="space-y-3">
      <h2 className="text-xl font-semibold" id="qms-heading">
        Station {report.station_id}: {report.start} to {report.end} (UTC)
      </h2>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Quality targets and measured values
          </caption>
          <thead className="bg-muted text-left">
            <tr>
              <th className="px-3 py-2" scope="col">
                Target
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                Goal
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                Measured
              </th>
              <th className="px-3 py-2" scope="col">
                Status
              </th>
              <th className="px-3 py-2" scope="col">
                What is counted
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {report.metrics.map((metric) => (
              <tr key={metric.key}>
                <th
                  className="px-3 py-2 text-left align-top font-medium"
                  scope="row"
                >
                  {metric.label}
                </th>
                <td className="px-3 py-2 text-right align-top tabular-nums">
                  {"≥"} {metric.target_percent}%
                </td>
                <td className="px-3 py-2 text-right align-top tabular-nums">
                  {percent(metric.value_percent)}
                  {metric.denominator ? (
                    <span className="text-muted-foreground block text-xs">
                      {metric.numerator} of {metric.denominator} {metric.unit}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2 align-top">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[metric.status]}`}
                  >
                    {STATUS_LABEL[metric.status]}
                  </span>
                </td>
                {/* Wide enough to read on a phone, where the table is moved sideways. */}
                <td className="min-w-72 px-3 py-2 align-top">
                  {metric.scope}
                  {metric.unmeasured_reason ? (
                    <span className="text-muted-foreground block">
                      Why there is no value: {metric.unmeasured_reason}
                    </span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
