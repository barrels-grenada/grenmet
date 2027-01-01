import type { WmoDeliveries } from "@barrelsgd/api-client";

interface Props {
  deliveries: WmoDeliveries;
}

const DAY_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  timeZone: "UTC",
  weekday: "short",
});

function formatDay(day: string): string {
  return DAY_FORMAT.format(new Date(`${day}T00:00:00Z`));
}

function share(count: number, expected: number): string {
  return `${expected === 0 ? 0 : (count / expected) * 100}%`;
}

/**
 * Last days of SYNOP deliveries recorded by eRegister, one row per UTC day.
 * Plain server-rendered table: the figures are printed, the bar is a visual
 * aid and carries no meaning of its own.
 */
export function WmoDeliveriesPanel({ deliveries }: Props) {
  const days = [...deliveries.days].reverse();
  const totals = days.reduce(
    (sum, d) => ({
      expected: sum.expected + d.expected,
      late: sum.late + d.late,
      missing: sum.missing + d.missing,
      onTime: sum.onTime + d.on_time,
      sendingOff: sum.sendingOff + (d.sending_off ?? 0),
    }),
    { expected: 0, late: 0, missing: 0, onTime: 0, sendingOff: 0 }
  );

  return (
    <section aria-labelledby="wmo-deliveries-heading" className="space-y-3">
      <h2 className="text-xl font-semibold" id="wmo-deliveries-heading">
        Station {deliveries.station_id}: SYNOP deliveries per day
      </h2>
      <p className="bg-muted max-w-3xl rounded-md border px-3 py-2 text-sm">
        {deliveries.source_note} Each day expects one report every hour (00 to
        23 UTC). On time means sent within {deliveries.on_time_minutes} minutes
        of the observation hour. Hours left unsent while the station's sending
        switch was off, or before the first hour to send, are shown as sending
        off: record only by design, not late and not missing. Days run midnight
        to midnight UTC, newest first.
      </p>
      <p className="text-sm" data-testid="wmo-totals">
        Last {days.length} days: {totals.onTime} on time, {totals.late} late,{" "}
        {totals.missing} missing, of {totals.expected} expected.
        {totals.sendingOff > 0
          ? ` ${totals.sendingOff} more hours were not sent because sending was switched off or had not started.`
          : null}
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Reports sent per UTC day for station {deliveries.station_id}
          </caption>
          <thead className="bg-muted text-left">
            <tr>
              <th className="px-3 py-2" scope="col">
                Day (UTC)
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                Expected
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                On time
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                Late
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                Missing
              </th>
              <th className="px-3 py-2 text-right" scope="col">
                Sending off
              </th>
              <th className="px-3 py-2" scope="col">
                Share
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {days.map((d) => (
              <tr key={d.day}>
                <th className="px-3 py-2 text-left font-normal" scope="row">
                  {formatDay(d.day)}
                </th>
                <td className="px-3 py-2 text-right tabular-nums">
                  {d.expected}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {d.on_time}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{d.late}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {d.missing}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {d.sending_off ?? 0}
                </td>
                <td className="px-3 py-2">
                  <div
                    aria-hidden="true"
                    className="bg-muted flex h-2 w-32 overflow-hidden rounded-full"
                  >
                    <span
                      className="bg-primary"
                      style={{ width: share(d.on_time, d.expected) }}
                    />
                    <span
                      className="bg-muted-foreground"
                      style={{ width: share(d.late, d.expected) }}
                    />
                    <span
                      className="bg-destructive"
                      style={{ width: share(d.missing, d.expected) }}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
