import type { Metadata } from "next";
import { Faults } from "@/components/fleet/history";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadFaults } from "@/lib/fleet/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Vehicle faults" };

const NOTHING: ReadonlySet<string> = new Set();

/** What the workshop has to do: the open faults, by vehicle. */
export default async function VehicleFaultsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/vehicles`;
  return (
    <ReportFrame
      load={(token) => loadFaults(token, org)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/vehicles/faults`}
      title="vehicle faults"
      what="The faults"
    >
      {({ count, faults, vehicles }) => {
        // Vehicles with a fault that stops them come first.
        const ids = [
          ...new Set(
            [
              ...faults.filter((fault) => fault.safety),
              ...faults.filter((fault) => !fault.safety),
            ].map((fault) => fault.vehicle_id)
          ),
        ];
        return (
          <>
            <a className={LINK} href={base}>
              All vehicles
            </a>
            <header>
              <h1 className="text-2xl font-semibold">Open faults</h1>
              <p>
                {count === 0
                  ? "No vehicle has an open fault."
                  : `${count} open.`}
              </p>
            </header>
            {count > faults.length ? (
              <p>
                Only the newest {faults.length} are shown. Each vehicle shows
                all of its own.
              </p>
            ) : null}
            {ids.map((id) => {
              const vehicle = vehicles.get(id);
              const name = vehicle
                ? `${vehicle.number}, ${vehicle.name}`
                : "Vehicle";
              return (
                <section aria-label={name} key={id}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-lg font-semibold break-words">
                      {name}
                    </h2>
                    <a
                      className={LINK}
                      href={`${base}/${encodeURIComponent(id)}`}
                    >
                      Open
                      <span className="sr-only">: {name}</span>
                    </a>
                  </div>
                  {/* The steps are on the vehicle's own page. */}
                  <Faults
                    api=""
                    can={NOTHING}
                    faults={faults.filter((fault) => fault.vehicle_id === id)}
                  />
                </section>
              );
            })}
          </>
        );
      }}
    </ReportFrame>
  );
}
