import { handleAction } from "@/lib/action-route";
import { addLogEntry } from "@/lib/actions";
import { entryFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

/** Add an ops log entry from the Now view. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  return handleAction(request, params, entryFormSchema, "entry", addLogEntry);
}
