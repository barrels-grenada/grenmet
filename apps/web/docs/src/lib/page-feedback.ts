import { feedbackSendPageFeedback, ResponseError } from "@barrelsgd/api-client";
import type { FeedbackInput } from "@/lib/feedback";
import { FEEDBACK_SITE } from "@/lib/feedback";
import { reportError } from "@/lib/report-error";

export type PageFeedbackResult = { ok: true } | { ok: false; message: string };

/**
 * Posts a "Was this page helpful?" answer straight from the browser to FastAPI
 * (`POST /api/v1/feedback`) at the API origin chosen when the site was built.
 * The API checks the Turnstile token and rate-limits; no personal data is sent.
 *
 * Answers the API refuses come back as `{ ok: false }` with a message for the
 * reader: 400 (verification) and 429 (rate limit) are expected and not reported.
 * Any other API failure (5xx, or an unexpected 4xx) is reported here, with its
 * status, before the fallback message is returned, because the form's catch
 * path is not reached for these. Network failures are thrown to the caller.
 */
export async function submitPageFeedback({
  apiUrl,
  input,
}: {
  apiUrl: string;
  input: FeedbackInput;
}): Promise<PageFeedbackResult> {
  try {
    await feedbackSendPageFeedback({
      baseURL: apiUrl,
      body: {
        site: FEEDBACK_SITE,
        page_path: input.pagePath,
        helpful: input.helpful,
        comment: input.comment || null,
        turnstile_token: input.turnstileToken,
      },
    }).unwrap();
    return { ok: true };
  } catch (error) {
    if (error instanceof ResponseError) {
      if (error.status === 400) {
        return { ok: false, message: "Verification failed. Please try again." };
      }
      if (error.status === 429) {
        return {
          ok: false,
          message: "Too many answers. Please try again shortly.",
        };
      }
      // Unexpected API failure: report it (reportError skips 4xx; the status
      // is on the error), then show the reader the same fallback as the form.
      reportError(error, "docs-feedback-api");
      return { ok: false, message: "We could not save your feedback." };
    }
    throw error;
  }
}
