import {
  ReviewHistory,
  ReviewList,
} from "@/components/access-reviews/review-panels";
import { readAccessReviews } from "@/lib/access-reviews-api";
import { unreadable } from "@/lib/roles-errors";

/** Streams in behind Suspense. A refusal or failure is shown as fixed wording. */
export async function ReviewsSection({ accessToken }: { accessToken: string }) {
  let data: Awaited<ReturnType<typeof readAccessReviews>>;
  try {
    data = await readAccessReviews(accessToken);
  } catch (error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {unreadable(error, "admin-access-reviews")}
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm">
        Unrestricted administrators:{" "}
        {data.superusers.length > 0 ? data.superusers.join(", ") : "None"}.
        Their administrator flag is reviewed separately from role assignments.
      </p>
      <ReviewList assignments={data.assignments} />
      <ReviewHistory reviews={data.reviews} />
    </div>
  );
}
