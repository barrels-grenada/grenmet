import { z } from "zod";
import { handleAction } from "@/lib/action-route";
import { setPaused } from "@/lib/inspections/data";

export const dynamic = "force-dynamic";

/** Go on with a paused inspection. FastAPI checks `inspections.inspections.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    z.object({}),
    "inspection-resume",
    (token, slug) => setPaused(token, slug, id, false),
    `/${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}`
  );
}
