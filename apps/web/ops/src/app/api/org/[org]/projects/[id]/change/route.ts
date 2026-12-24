import { handleAction } from "@/lib/action-route";
import { changeProjectSchema } from "@/lib/report-inputs";
import { changeProject } from "@/lib/reports";

export const dynamic = "force-dynamic";

/** The weekly note, or archive. FastAPI checks `opslog.projects.write` and `.manage`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; id: string }> }
) {
  const { org, id } = await params;
  return handleAction(
    request,
    Promise.resolve({ org }),
    changeProjectSchema,
    "project-change",
    (token, slug, input) => changeProject(token, slug, id, input),
    `/${encodeURIComponent(org)}/projects`
  );
}
