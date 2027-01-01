import { handleAction } from "@/lib/action-route";
import {
  categoryFollowFormSchema,
  setCategoryFollow,
} from "@/lib/log-following";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  {
    params,
  }: { params: Promise<{ org: string; logId: string; categoryId: string }> }
) {
  const { org, logId, categoryId } = await params;
  return handleAction(
    request,
    params,
    categoryFollowFormSchema,
    "log-follow",
    (token, slug, input) => setCategoryFollow(token, slug, categoryId, input),
    `/${encodeURIComponent(org)}/log/following?log=${encodeURIComponent(logId)}`
  );
}
