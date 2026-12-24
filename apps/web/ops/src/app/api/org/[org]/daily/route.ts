import { handleAction } from "@/lib/action-route";
import { startReportSchema } from "@/lib/report-inputs";
import { startReport } from "@/lib/reports";

export const dynamic = "force-dynamic";

/** Start or open the report of a day. FastAPI checks `opslog.reports.write`. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  return params.then(({ org }) =>
    handleAction(
      request,
      params,
      startReportSchema,
      "report-start",
      startReport,
      `/${encodeURIComponent(org)}/daily`
    )
  );
}
