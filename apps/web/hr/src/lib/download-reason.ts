/** Why a file did not open, as `?download=` on the page its link is on. */
export type DownloadReason =
  | "account"
  | "again"
  | "missing"
  | "replaced"
  | "unavailable";

export const DOWNLOAD_WORDS: Record<DownloadReason, string> = {
  account:
    "Not opened: this page was opened for another person than the one who is signed in now, or it is out of date. Check the name at the top. If it is yours, open the document again. If not, sign out and sign in as yourself.",
  again:
    "Open the document from this page. Check first that the name at the top is yours.",
  missing: "This document is not there for you any more.",
  replaced: "There is a newer version of this document. Open that one.",
  unavailable:
    "We could not open the document just now. Try again in a minute.",
};
