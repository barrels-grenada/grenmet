import type { QcFlaggedObservation, QcLimitsRead } from "@barrelsgd/api-client";

const OFF = "Off";

function show(value: number | null | undefined): string {
  return value === null || value === undefined ? OFF : String(value);
}

/** Plain server-rendered tables: they read with scripts off. */
export function QcLimitsTable({ limits }: { limits: QcLimitsRead[] }) {
  return (
    <section aria-labelledby="qc-limits-heading" className="space-y-3">
      <h2 className="text-xl font-semibold" id="qc-limits-heading">
        Limits
      </h2>
      {limits.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No limits are set, so no value is checked. Checks only warn: they
          never block saving or sending.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <caption className="sr-only">
              Automatic value-check limits per element and station
            </caption>
            <thead className="bg-muted text-left">
              <tr>
                {[
                  "Element",
                  "Station",
                  "Lowest",
                  "Highest",
                  "Largest step",
                  "Step window (min)",
                  "Equal in a row",
                  "Spike window",
                  "Spike deviation",
                ].map((name) => (
                  <th className="px-3 py-2" key={name} scope="col">
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {limits.map((row) => (
                <tr key={`${row.station_id ?? "*"}:${row.element}`}>
                  <th className="px-3 py-2 text-left font-medium" scope="row">
                    {row.element}
                  </th>
                  <td className="px-3 py-2">
                    {row.station_id ?? "All stations"}
                  </td>
                  <td className="px-3 py-2">{show(row.range_min)}</td>
                  <td className="px-3 py-2">{show(row.range_max)}</td>
                  <td className="px-3 py-2">{show(row.max_step)}</td>
                  <td className="px-3 py-2">{show(row.step_window_minutes)}</td>
                  <td className="px-3 py-2">{show(row.stuck_count)}</td>
                  <td className="px-3 py-2">{show(row.spike_window)}</td>
                  <td className="px-3 py-2">{show(row.spike_sigma)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const FLAG_LABEL: Record<string, string> = {
  out_of_range: "Out of range",
  spike: "Spike",
  step: "Step",
  stuck: "Stuck",
};

export function QcFlagsTable({ flags }: { flags: QcFlaggedObservation[] }) {
  return (
    <section aria-labelledby="qc-flags-heading" className="space-y-3">
      <h2 className="text-xl font-semibold" id="qc-flags-heading">
        Recently flagged values
      </h2>
      {flags.length === 0 ? (
        <p className="text-muted-foreground text-sm">No value is flagged.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <caption className="sr-only">
              Values the automatic checks flagged
            </caption>
            <thead className="bg-muted text-left">
              <tr>
                {["Time (UTC)", "Station", "Element", "Value", "Flags"].map(
                  (name) => (
                    <th className="px-3 py-2" key={name} scope="col">
                      {name}
                    </th>
                  )
                )}
              </tr>
            </thead>
            <tbody className="divide-y">
              {flags.map((item) => (
                <tr
                  key={`${item.station_id}:${item.element}:${item.valid_time_utc}:${item.source}`}
                >
                  <td className="px-3 py-2">{item.valid_time_utc}</td>
                  <td className="px-3 py-2">{item.station_id}</td>
                  <td className="px-3 py-2">{item.element}</td>
                  <td className="px-3 py-2">
                    {item.value ?? "No value"}
                    {item.unit ? ` ${item.unit}` : ""}
                  </td>
                  <td className="px-3 py-2">
                    {item.qc_flags.map((f) => FLAG_LABEL[f] ?? f).join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
