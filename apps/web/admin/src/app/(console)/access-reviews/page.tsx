import type { Metadata } from "next";
import { Suspense } from "react";
import { ReviewsSection } from "@/components/access-reviews/reviews-section";
import { PageHeader } from "@/components/page-header";
import { StaffOnly } from "@/components/staff-only";
import { StepUpPrompt } from "@/components/step-up-prompt";
import { reviewNoticeFor } from "@/lib/access-reviews-form";
import { requireGate } from "@/lib/staff-gate";

export const metadata: Metadata = { title: "Access reviews" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

export default async function AccessReviewsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const gate = await requireGate("/access-reviews");
  if (gate.status !== "staff")
    return <StaffOnly account={gate.userId} email={gate.email} />;
  const noticeCode = one((await searchParams).notice);
  const notice = reviewNoticeFor(noticeCode);

  return (
    <>
      <PageHeader
        description="Review each person's role, permissions, scope and expiry. Retain or revoke with a reason; it is recorded. Revoking needs your authenticator."
        title="Access reviews"
      />
      <StepUpPrompt code={noticeCode} />
      {notice ? (
        <p className="text-sm" role="status">
          {notice}
        </p>
      ) : null}
      <Suspense
        fallback={
          <p className="text-muted-foreground text-sm">
            Loading access reviews…
          </p>
        }
      >
        <ReviewsSection accessToken={gate.accessToken} />
      </Suspense>
    </>
  );
}
