import { NextResponse } from "next/server";
import { handleAction } from "@/lib/action-route";
import { CHANGES, changeIssue, isChange } from "@/lib/safety/changes";
import { keptTextPage } from "@/lib/safety/kept-text";

export const dynamic = "force-dynamic";

/** One change to a safety issue (`CHANGES` lists them). FastAPI decides the right. */
export async function POST(
  request: Request,
  {
    params,
  }: {
    params: Promise<{
      change: string;
      id: string;
      org: string;
      programme: string;
    }>;
  }
) {
  const { change, id, org, programme } = await params;
  if (!isChange(change)) {
    return NextResponse.json({ error: "not-found" }, { status: 404 });
  }
  const back = `/${encodeURIComponent(org)}/safety/${encodeURIComponent(programme)}/${encodeURIComponent(id)}`;
  return handleAction(
    request,
    Promise.resolve({ org }),
    CHANGES[change].schema,
    CHANGES[change].form,
    (token, slug, input) =>
      changeIssue(token, slug, { change, id, programme }, input),
    back,
    undefined,
    keptTextPage(back)
  );
}
