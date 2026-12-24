/** Why a file did not open, as `?download=` on the page its link is on. */
export type DownloadReason = "missing" | "replaced" | "unavailable";

export const DOWNLOAD_WORDS: Record<DownloadReason, string> = {
  missing: "This document is not there for you any more.",
  replaced: "There is a newer version of this document. Open that one.",
  unavailable:
    "We could not open the document just now. Try again in a minute.",
};
