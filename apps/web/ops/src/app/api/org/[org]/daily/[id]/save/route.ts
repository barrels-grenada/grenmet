import { handleAction } from "@/lib/action-route";
import { saveReportSchema } from "@/lib/report-inputs";
import { saveReport } from "@/lib/reports";

export const dynamic = "force-dynamic";

/** Save the typed fields, or save and send. FastAPI checks `opslog.reports.write` and `.submit`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    saveReportSchema,
    "report-save",
    (token, slug, input) => saveReport(token, slug, id, input),
    `/${encodeURIComponent(org)}/daily/${encodeURIComponent(id)}/edit`
  );
}
