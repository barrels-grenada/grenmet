import type { DefectPublic, VehiclePublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { Drive } from "@/components/fleet/drive";
import { Checks, Events, Faults } from "@/components/fleet/history";
import { KeyState } from "@/components/fleet/key-state";
import { Block, Release, ReportFault, Retire } from "@/components/fleet/steps";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { loadVehicle } from "@/lib/fleet/data";
import { DATE_WORDS, KIND_WORDS } from "@/lib/fleet/words";
import { shortDay } from "@/lib/report-format";

export const dynamic = "force-dynamic";

// No name of a vehicle in the browser's title.
export const metadata: Metadata = { title: "Vehicle" };

const DATES = ["licence_until", "insurance_until", "service_due_on"] as const;
const PAGE = /^(?:[1-9]\d{0,5}|1000000)$/u;

function Details({ vehicle }: { vehicle: VehiclePublic }) {
  const rows: [string, string | null][] = [
    ["Kind", KIND_WORDS[vehicle.kind]],
    ["Place", vehicle.home_place],
    ["Registration", vehicle.registration],
    ["Asset code", vehicle.asset_code],
    ...DATES.map((field): [string, string | null] => [
      DATE_WORDS[field],
      vehicle[field] ? shortDay(vehicle[field]) : null,
    ]),
  ];
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2">
      {rows.map(([name, value]) => (
        <div className="contents" key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="break-words">{value ?? "Not filled in"}</dd>
        </div>
      ))}
    </dl>
  );
}

function Part({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** The steps this person may take now; none on a retired vehicle. */
function Steps({
  can,
  org,
  vehicle,
}: {
  can: ReadonlySet<string>;
  org: string;
  vehicle: VehiclePublic;
}) {
  if (vehicle.status === "retired") return null;
  const page = `/${encodeURIComponent(org)}/vehicles/${encodeURIComponent(vehicle.id)}`;
  const api = `/api/org${page}`;
  const blocked = vehicle.status === "blocked";
  const first = vehicle.drive === "check_first";
  return (
    <div className="space-y-4">
      {can.has("fleet.vehicles.check") ? (
        <a className={first ? BUTTON : LINK} href={`${page}/check`}>
          {first ? "Check it now" : "Check it again"}
        </a>
      ) : null}
      {can.has("fleet.defects.report") ? <ReportFault api={api} /> : null}
      {can.has("fleet.vehicles.block") && !blocked ? <Block api={api} /> : null}
      {can.has("fleet.vehicles.release") && blocked ? (
        <Release api={api} vehicle={vehicle} />
      ) : null}
      {can.has("fleet.vehicles.write") ? (
        <a className={LINK} href={`${page}/edit`}>
          Change details and dates
        </a>
      ) : null}
      {can.has("fleet.vehicles.retire") ? <Retire api={api} /> : null}
    </div>
  );
}

function OpenFaults({
  can,
  faults,
  page,
  path,
}: {
  can: ReadonlySet<string>;
  faults: { count: number; data: DefectPublic[]; total_pages: number };
  page: number;
  path: string;
}) {
  return (
    <Part title="Open faults">
      {faults.count > 0 ? (
        <p>
          {faults.count === 1 ? "1 open fault" : `${faults.count} open faults`}
        </p>
      ) : null}
      {faults.count > 0 && faults.data.length === 0 ? (
        <p>There are no faults on this page.</p>
      ) : (
        <Faults api={`/api/org${path}`} can={can} faults={faults.data} />
      )}
      {page > 1 || page < faults.total_pages ? (
        <nav aria-label="Fault pages" className="flex flex-wrap gap-2">
          {page > 1 ? (
            <a
              className={LINK}
              href={`${path}?page=${Math.min(page - 1, faults.total_pages)}`}
            >
              Newer faults
            </a>
          ) : null}
          {page < faults.total_pages ? (
            <a className={LINK} href={`${path}?page=${page + 1}`}>
              Older faults
            </a>
          ) : null}
        </nav>
      ) : null}
    </Part>
  );
}

export default async function VehiclePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; org: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  const { id, org } = await params;
  const { page: asked } = await searchParams;
  const page =
    typeof asked === "string" && PAGE.test(asked) ? Number(asked) : 1;
  const base = `/${encodeURIComponent(org)}/vehicles`;
  const path = `${base}/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadVehicle(token, org, id, page)}
      org={org}
      part="Keys and vehicles"
      path={page === 1 ? path : `${path}?page=${page}`}
      title="vehicle"
      what="The vehicle"
    >
      {({ can, checks, events, faults, keys, list, vehicle }) => (
        <>
          <a className={LINK} href={base}>
            All vehicles
          </a>
          <header>
            <h1 className="text-2xl font-semibold break-words">
              {vehicle.number}
            </h1>
            {vehicle.name === vehicle.number ? null : (
              <p className="break-words">{vehicle.name}</p>
            )}
          </header>
          <Drive vehicle={vehicle} />
          <Steps can={can} org={org} vehicle={vehicle} />
          {faults ? (
            <OpenFaults can={can} faults={faults} page={page} path={path} />
          ) : null}
          {keys && keys.length > 0 ? (
            <Part title="Keys">
              <ul className="divide-y">
                {keys.map((item) => (
                  <li className="space-y-2 py-4" key={item.id}>
                    <a
                      className={LINK}
                      href={`/${encodeURIComponent(org)}/keys/${encodeURIComponent(item.id)}`}
                    >
                      {item.number}
                    </a>
                    <KeyState item={item} />
                  </li>
                ))}
              </ul>
            </Part>
          ) : null}
          <Part title="Details">
            <Details vehicle={vehicle} />
          </Part>
          <Part title="Last checks">
            <Checks checks={checks} points={list.points} />
          </Part>
          <Part title="Changes">
            <Events events={events} />
          </Part>
        </>
      )}
    </ReportFrame>
  );
}
