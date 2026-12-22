import type { CapPostEventReviewPublic } from "@barrelsgd/api-client";
import { grenadaTime } from "@/components/desk/desk-panels";
import { PostEventReviewForm } from "@/components/desk/post-event-review-form";
import { STAFF_ACTOR_LABEL } from "@/lib/desk/audit-labels";

export interface PostEventReviewsProps {
  alertId: string;
  /** `cap.postevent.record`: show the form under the notes. */
  canRecord: boolean;
  /** Notes in the API's order. `null` when the log could not be read. */
  reviews: readonly CapPostEventReviewPublic[] | null;
}

/**
 * What went well and what to change, written after a warning closed. Staff
 * only. The form sits under the notes, and it still shows when the notes could
 * not be read.
 */
export function PostEventReviews({
  alertId,
  canRecord,
  reviews,
}: PostEventReviewsProps) {
  return (
    <section
      aria-labelledby="alert-review-notes-heading"
      className="bg-card space-y-3 rounded-xl border p-4"
    >
      <h2 className="font-semibold" id="alert-review-notes-heading">
        Review notes
      </h2>
      <p className="text-body-sm text-muted-foreground">
        What went well and what to change, for the next warning. Staff only.
      </p>
      {reviews === null ? (
        <p className="text-body-sm text-muted-foreground" role="status">
          The review notes could not be loaded. This does not mean that there
          are none.
        </p>
      ) : null}
      {reviews !== null && reviews.length === 0 ? (
        <p className="text-body-sm text-muted-foreground">
          No review note yet.
        </p>
      ) : null}
      {reviews !== null && reviews.length > 0 ? (
        <ol className="space-y-3">
          {reviews.map((review) => (
            // The label is neutral when the API knows no name.
            <li
              className="border-border min-w-0 space-y-1 border-t pt-3 first:border-t-0 first:pt-0"
              key={review.id}
            >
              <p className="text-body-sm [overflow-wrap:anywhere]">
                {grenadaTime(review.created_at)} · Recorded by:{" "}
                {review.recorded_by_name ?? STAFF_ACTOR_LABEL}
              </p>
              <p className="text-body-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
                {review.body}
              </p>
            </li>
          ))}
        </ol>
      ) : null}
      {canRecord ? (
        <div className="border-border border-t pt-4">
          <PostEventReviewForm alertId={alertId} />
        </div>
      ) : null}
    </section>
  );
}
