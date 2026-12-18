import { z } from "zod";
import { handleAction } from "@/lib/action-route";
import { closeIncidentById } from "@/lib/actions";

export const dynamic = "force-dynamic";

/** Close an incident. FastAPI checks `incidents.incidents.close` and the required checklist. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    z.object({}),
    "close",
    (token, slug) => closeIncidentById(token, slug, id),
    `/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`
  );
}
