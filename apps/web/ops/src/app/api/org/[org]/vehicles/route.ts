import { handleAction } from "@/lib/action-route";
import { newVehicleSchema } from "@/lib/fleet/inputs";
import { addVehicle } from "@/lib/fleet/steps";
import { keptTextPage } from "@/lib/kept-text";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** Add a vehicle. FastAPI checks `fleet.vehicles.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/vehicles/new`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(newVehicleSchema),
    "vehicle-new",
    addVehicle,
    back,
    undefined,
    keptTextPage(back, typedField)
  );
}
