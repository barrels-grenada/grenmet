import "server-only";
import type { ReviewInput } from "@barrelsgd/api-client";
import {
  accessReviewDataSchema,
  reviewPublicSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";

// `GET /auth/access-reviews` needs `auth.access_reviews.read`; `POST /auth/access-reviews/{id}` needs the
// `auth.access_reviews.decide` key and a fresh step-up to revoke. FastAPI decides all of it.

export function readAccessReviews(accessToken: string) {
  return authApiFetch(
    getAuthConfig(),
    "/auth/access-reviews",
    accessReviewDataSchema,
    { accessToken }
  );
}

export function recordAccessReview(
  accessToken: string,
  assignmentId: string,
  body: ReviewInput
) {
  return authApiFetch(
    getAuthConfig(),
    `/auth/access-reviews/${encodeURIComponent(assignmentId)}`,
    reviewPublicSchema,
    { accessToken, body, method: "POST" }
  );
}
