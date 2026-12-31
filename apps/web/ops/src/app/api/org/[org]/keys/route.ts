import { handleAction } from "@/lib/action-route";
import { newKeySchema } from "@/lib/fleet/key-inputs";
import { addKey } from "@/lib/fleet/keys";
import { keptTextPage } from "@/lib/kept-text";
import { oneBreak } from "@/lib/step-route";
import { typedField } from "@/lib/typed-fields";

export const dynamic = "force-dynamic";

/** Add a key. FastAPI checks `fleet.keys.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/keys/new`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    oneBreak(newKeySchema),
    "key-new",
    addKey,
    back,
    undefined,
    keptTextPage(back, typedField)
  );
}
