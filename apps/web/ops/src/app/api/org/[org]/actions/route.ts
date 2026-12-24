import { handleAction } from "@/lib/action-route";
import { newActionSchema } from "@/lib/report-inputs";
import { addAction } from "@/lib/reports";

export const dynamic = "force-dynamic";

/** Write an action. FastAPI checks `opslog.actions.assign`. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  return params.then(({ org }) =>
    handleAction(
      request,
      params,
      newActionSchema,
      "action-new",
      addAction,
      `/${encodeURIComponent(org)}/actions`
    )
  );
}
