import { handleAction } from "@/lib/action-route";
import { reportIssue } from "@/lib/safety/changes";
import { newIssueSchema } from "@/lib/safety/inputs";
import { keptTextPage } from "@/lib/safety/kept-text";

export const dynamic = "force-dynamic";

/** Report a safety issue, by hand or from an incident. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string }> }
) {
  const { org } = await params;
  const back = `/${encodeURIComponent(org)}/safety/new`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    newIssueSchema,
    "issue-new",
    reportIssue,
    back,
    undefined,
    keptTextPage((raw) => {
      const { incident } = (raw ?? {}) as { incident?: unknown };
      return typeof incident === "string" && incident
        ? `${back}?incident=${encodeURIComponent(incident)}`
        : back;
    })
  );
}
