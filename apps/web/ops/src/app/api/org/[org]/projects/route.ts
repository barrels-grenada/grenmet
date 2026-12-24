import { handleAction } from "@/lib/action-route";
import { newProjectSchema } from "@/lib/report-inputs";
import { addProject } from "@/lib/reports";

export const dynamic = "force-dynamic";

/** Add a project. FastAPI checks `opslog.projects.manage`. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  return params.then(({ org }) =>
    handleAction(
      request,
      params,
      newProjectSchema,
      "project-new",
      addProject,
      `/${encodeURIComponent(org)}/projects`
    )
  );
}
