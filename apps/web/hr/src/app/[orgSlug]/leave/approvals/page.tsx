import type { Route } from "next";
import { redirect } from "next/navigation";

interface OldLeaveApprovalsProps {
  params: Promise<{ orgSlug: string }>;
}

/** Leave approvals moved into Approvals; an old link or bookmark goes there. */
export default async function OldLeaveApprovalsPage({
  params,
}: OldLeaveApprovalsProps) {
  const { orgSlug } = await params;
  redirect(`/${encodeURIComponent(orgSlug)}/approvals` as Route);
}
