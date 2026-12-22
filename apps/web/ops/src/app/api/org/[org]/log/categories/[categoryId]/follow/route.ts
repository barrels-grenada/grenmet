import { handleAction } from "@/lib/action-route";
import { saveFollowing } from "@/lib/following";
import { categoryFollowFormSchema } from "@/lib/inputs";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ org: string; categoryId: string }> }
) {
  const { org, categoryId } = await params;
  // Only the category identifies the write. The log is for the return link.
  const logId = new URL(request.url).searchParams.get("log") ?? "";
  return handleAction(
    request,
    params,
    categoryFollowFormSchema,
    "follow",
    (token, slug, input) =>
      saveFollowing(token, slug, { categoryId, ...input }),
    `/${encodeURIComponent(org)}/log/following?log=${encodeURIComponent(logId)}`
  );
}
