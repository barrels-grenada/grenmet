/** Names the account that a page was opened for, on every write from that page. */
export const PAGE_ACCOUNT_HEADER = "x-page-account";
/** The status and code of a write refused because of it. No API route answers 412. */
export const PAGE_ACCOUNT_STATUS = 412;
export const ACCOUNT_CHANGED = "account_changed";

/** The body of a refused write when the page belongs to another account. */
export interface AccountChangedBody {
  code: typeof ACCOUNT_CHANGED;
  detail: string;
  signed_in: { email: string; name: string };
}

/** The reason of a write refused because of the account of its page, or null. */
export function pageAccountReason(error: unknown): string | null {
  const { data, status } = (error ?? {}) as {
    data?: unknown;
    status?: unknown;
  };
  if (status !== PAGE_ACCOUNT_STATUS) return null;
  const { detail } = (data ?? {}) as { detail?: unknown };
  return typeof detail === "string" ? detail : null;
}

/** What to tell the person about a failed write: the reason above, or the error's own words. */
export function failureText(
  error: unknown,
  fallback = "Something went wrong"
): string {
  const own = error instanceof Error ? error.message : fallback;
  return pageAccountReason(error) ?? own;
}

/**
 * The answer to a register page from before this check when it asks for the
 * checks, which it does before every save and approval. It lists these words above
 * the form; of a refusal it would only say that the checks could not run.
 */
export const OLD_REGISTER_PAGE = {
  issues: [
    {
      code: "page_out_of_date",
      field: "This page",
      message:
        "it is older than the last update, and nothing more can be saved from it. Write your values down, reload the page, and check whose name it shows before you enter them again.",
      severity: "error",
    },
  ],
  valid: false,
} as const;
