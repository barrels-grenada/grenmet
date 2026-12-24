import type { Metadata } from "next";
import { VehicleFields } from "@/components/fleet/vehicle-fields";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { loadVehicleForm, VEHICLE_CONFLICT } from "@/lib/fleet/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Change a vehicle" };

export default async function EditVehiclePage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const page = `/${encodeURIComponent(org)}/vehicles/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadVehicleForm(token, org, id)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/vehicles/${id}/edit`}
      title="change a vehicle"
      what="The vehicle"
      words={{ "vehicle-edit": { conflict: VEHICLE_CONFLICT } }}
    >
      {({ can, places, vehicle }) => (
        <>
          <a className={LINK} href={page}>
            Back to the vehicle
          </a>
          <h1 className="text-2xl font-semibold break-words">
            Change {vehicle?.number}
          </h1>
          {can.has("fleet.vehicles.write") && vehicle?.status !== "retired" ? (
            <KeptForm
              action={`/api/org${page}/edit`}
              className="max-w-xl space-y-4"
            >
              <VehicleFields places={places} vehicle={vehicle} />
              <button className={BUTTON} type="submit">
                Save the details
              </button>
            </KeptForm>
          ) : (
            <p>
              {vehicle?.status === "retired"
                ? "This vehicle is retired and stays as it is."
                : "Changing vehicles is not part of your role. Ask an administrator."}
            </p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
