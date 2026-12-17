import type { MissingHours } from "@barrelsgd/api-client";
import { RecoverButton } from "./recover-button";

const STATUS_LABEL = {
  late: "Sent late",
  missing: "Missing",
  pending: "Not due yet",
  recorded: "Recorded, not sent",
  sent: "Sent",
} as const;

const STATUS_STYLE = {
  late: "bg-muted text-foreground",
  missing: "bg-destructive/10 text-destructive",
  pending: "bg-muted text-muted-foreground",
  recorded: "bg-primary/10 text-primary",
  sent: "bg-primary/10 text-primary",
} as const;

/** Hours that can still be recovered: nothing was sent for them. */
export function canRecover(status: keyof typeof STATUS_LABEL): boolean {
  return status === "missing" || status === "recorded";
}

function clock(iso: string): string {
  return `${iso.slice(11, 16)} UTC`;
}

/**
 * One UTC day of the station's observer hours. Plain server-rendered table: the
 * status is written out, colour is only a cue, and it reads with scripts off.
 */
export function MissingHoursDay({ report }: { report: MissingHours }) {
  const { counts } = report;
  return (
    <section aria-labelledby="missing-heading" className="space-y-3">
      <h2 className="text-xl font-semibold" id="missing-heading">
        Station {report.station_id}: {report.start} (UTC)
      </h2>
      <p className="text-sm" data-testid="missing-counts">
        {counts.missing} missing, {counts.recorded} recorded but not sent,{" "}
        {counts.late} sent late, {counts.sent} sent, {counts.pending} not due
        yet.
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <caption className="sr-only">Observer hours and their status</caption>
          <thead className="bg-muted text-left">
            <tr>
              <th className="px-3 py-2" scope="col">
                Hour
              </th>
              <th className="px-3 py-2" scope="col">
                Status
              </th>
              <th className="px-3 py-2" scope="col">
                Sent at
              </th>
              <th className="px-3 py-2" scope="col">
                Recover
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {report.hours.map((item) => (
              <tr key={item.hour}>
                <th className="px-3 py-2 text-left font-medium" scope="row">
                  {clock(item.hour)}
                </th>
                <td className="px-3 py-2">
                  <span
                    className={`rounded px-2 py-0.5 ${STATUS_STYLE[item.status]}`}
                  >
                    {STATUS_LABEL[item.status]}
                  </span>
                  {item.observation_state && item.status === "recorded" ? (
                    <span className="text-muted-foreground ml-2">
                      ({item.observation_state})
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2">
                  {item.sent_at ? clock(item.sent_at) : "—"}
                </td>
                <td className="px-3 py-2">
                  {canRecover(item.status) ? (
                    <RecoverButton hour={item.hour} />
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
