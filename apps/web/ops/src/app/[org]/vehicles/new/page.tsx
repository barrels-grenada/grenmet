import type { Metadata } from "next";
import { FixedFields, VehicleFields } from "@/components/fleet/vehicle-fields";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { loadVehicleForm, VEHICLE_CONFLICT } from "@/lib/fleet/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Add a vehicle" };

export default async function NewVehiclePage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/vehicles`;
  return (
    <ReportFrame
      load={(token) => loadVehicleForm(token, org)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/vehicles/new`}
      title="add a vehicle"
      what="The vehicles"
      words={{ "vehicle-new": { conflict: VEHICLE_CONFLICT } }}
    >
      {({ can, places }) => (
        <>
          <a className={LINK} href={base}>
            All vehicles
          </a>
          <h1 className="text-2xl font-semibold">Add a vehicle</h1>
          {can.has("fleet.vehicles.write") ? (
            <KeptForm action={`/api/org${base}`} className="max-w-xl space-y-4">
              <FixedFields />
              <VehicleFields places={places} vehicle={null} />
              <button className={BUTTON} type="submit">
                Add the vehicle
              </button>
            </KeptForm>
          ) : (
            <p>
              Adding vehicles is not part of your role. Ask an administrator.
            </p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
