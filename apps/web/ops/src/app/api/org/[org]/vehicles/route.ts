import { handleAction } from "@/lib/action-route";
import { addVehicle } from "@/lib/fleet/data";
import { newVehicleSchema } from "@/lib/fleet/inputs";

export const dynamic = "force-dynamic";

/** Add a vehicle. FastAPI checks `fleet.vehicles.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    newVehicleSchema,
    "vehicle-new",
    addVehicle,
    `/${encodeURIComponent(org)}/vehicles/new`
  );
}
