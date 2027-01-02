import type { Drive as Advice, VehiclePublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { Drive } from "@/components/fleet/drive";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadVehicles } from "@/lib/fleet/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Vehicles" };

/** What needs somebody stands first. */
const PARTS: { drive: Advice; title: string }[] = [
  { drive: "check_first", title: "Check before driving" },
  { drive: "yes", title: "Ready to drive" },
  { drive: "no", title: "Not to be driven" },
];
const LONGEST_SEARCH = 160;

function Row({
  base,
  mayCheck,
  vehicle,
}: {
  base: string;
  mayCheck: boolean;
  vehicle: VehiclePublic;
}) {
  const page = `${base}/${encodeURIComponent(vehicle.id)}`;
  const about = `${vehicle.number}, ${vehicle.name}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
      <div className="min-w-0 space-y-1">
        <p className="text-lg font-semibold break-words">
          {vehicle.name === vehicle.number ? vehicle.name : about}
        </p>
        <p className="text-muted-foreground break-words">
          {vehicle.home_place}
          {vehicle.registration ? `, ${vehicle.registration}` : ""}
        </p>
        <Drive vehicle={vehicle} />
      </div>
      <div className="flex flex-wrap gap-3">
        {mayCheck && vehicle.drive === "check_first" ? (
          <a className={BUTTON} href={`${page}/check`}>
            Check
            <span className="sr-only">: {about}</span>
          </a>
        ) : null}
        <a className={LINK} href={page}>
          Open
          <span className="sr-only">: {about}</span>
        </a>
      </div>
    </li>
  );
}

function Search({ base, q }: { base: string; q: string }) {
  return (
    <form
      action={base}
      autoComplete="off"
      className="flex flex-wrap items-end gap-3"
    >
      <label className="block min-w-0 grow sm:max-w-sm">
        Find by number, name or registration
        <input
          className={FIELD}
          defaultValue={q}
          maxLength={LONGEST_SEARCH}
          name="q"
          type="search"
        />
      </label>
      <button className={LINK} type="submit">
        Find
      </button>
      {q ? (
        <a className={LINK} href={base}>
          Show all in use
        </a>
      ) : null}
    </form>
  );
}

export default async function VehiclesPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const [{ org }, asked] = await Promise.all([params, searchParams]);
  const q = (typeof asked.q === "string" ? asked.q : "")
    .trim()
    .slice(0, LONGEST_SEARCH);
  const base = `/${encodeURIComponent(org)}/vehicles`;
  return (
    <ReportFrame
      load={(token) => loadVehicles(token, org, q)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/vehicles`}
      title="vehicles"
      what="The vehicles"
    >
      {({ can, count, vehicles }) => (
        <>
          <header>
            <h1 className="text-2xl font-semibold">Vehicles</h1>
            <p>
              {q
                ? `Found for "${q}": ${count}. Retired vehicles are included.`
                : `In use: ${count}.`}
            </p>
          </header>
          <Search base={base} q={q} />
          <div className="flex flex-wrap gap-3">
            {can.has("fleet.defects.read") ? (
              <a className={LINK} href={`${base}/faults`}>
                Open faults
              </a>
            ) : null}
            {can.has("fleet.vehicles.write") ? (
              <a className={LINK} href={`${base}/new`}>
                Add a vehicle
              </a>
            ) : null}
          </div>
          {count === 0 && !q ? <p>No vehicle is registered yet.</p> : null}
          {count > vehicles.length ? (
            <p>
              Only the first {vehicles.length} of {count} are shown. Use the
              search for the others.
            </p>
          ) : null}
          {PARTS.map(({ drive, title }) => {
            const part = vehicles.filter((v) => v.drive === drive);
            return part.length === 0 ? null : (
              <section aria-label={title} key={drive}>
                <h2 className="text-lg font-semibold">
                  {title} ({part.length})
                </h2>
                <ul className="divide-y">
                  {part.map((vehicle) => (
                    <Row
                      base={base}
                      key={vehicle.id}
                      mayCheck={can.has("fleet.vehicles.check")}
                      vehicle={vehicle}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </>
      )}
    </ReportFrame>
  );
}
