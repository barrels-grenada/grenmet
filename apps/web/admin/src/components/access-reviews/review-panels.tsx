import type { ReviewAssignment, ReviewPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { recordAccessReviewAction } from "@/app/(console)/access-reviews/actions";
import { REASON_MAX, REASON_MIN } from "@/lib/access-reviews-form";

function ReviewRow({ assignment }: { assignment: ReviewAssignment }) {
  const label = `${assignment.name} ${assignment.role}`;
  return (
    <li>
      <details className="rounded-lg border p-4">
        <summary className="cursor-pointer font-medium">
          {assignment.name} · {assignment.role} · {assignment.scope}
          {assignment.department_id ? ` / ${assignment.department_id}` : ""}
        </summary>
        <p className="py-2 text-sm">
          Effective from {assignment.effective_from}; ends{" "}
          {assignment.effective_to ?? "without expiry"}.
        </p>
        {assignment.is_superuser ? (
          <p className="text-sm">
            This person also has unrestricted administrator access; revoking
            this role does not remove that access.
          </p>
        ) : null}
        <ul className="my-2 list-disc ps-5 text-sm">
          {assignment.permissions.map((key) => (
            <li key={key}>{key}</li>
          ))}
        </ul>
        <form action={recordAccessReviewAction} className="space-y-3">
          <input name="assignment_id" type="hidden" value={assignment.id} />
          <Input
            aria-label={`Review reason for ${label}`}
            maxLength={REASON_MAX}
            minLength={REASON_MIN}
            name="reason"
            placeholder="Reason for retaining or revoking access"
            required
          />
          <div className="flex gap-2">
            <Button name="decision" type="submit" value="RETAIN">
              Retain
            </Button>
            <Button
              name="decision"
              type="submit"
              value="REVOKE"
              variant="destructive"
            >
              Revoke
            </Button>
          </div>
        </form>
      </details>
    </li>
  );
}

export function ReviewList({
  assignments,
}: {
  assignments: readonly ReviewAssignment[];
}) {
  if (assignments.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">No assignments to review.</p>
    );
  }
  return (
    <ul className="space-y-3">
      {assignments.map((assignment) => (
        <ReviewRow assignment={assignment} key={assignment.id} />
      ))}
    </ul>
  );
}

export function ReviewHistory({
  reviews,
}: {
  reviews: readonly ReviewPublic[];
}) {
  return (
    <details>
      <summary className="cursor-pointer">
        Review history ({reviews.length})
      </summary>
      <ul className="space-y-2 pt-2 text-sm">
        {reviews.map((review) => (
          <li key={review.id}>
            {review.created_at} · {review.decision} · {review.reason} · reviewer{" "}
            {review.reviewer_id} · assignment {review.assignment_id}
          </li>
        ))}
      </ul>
    </details>
  );
}
