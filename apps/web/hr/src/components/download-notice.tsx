import { DOWNLOAD_WORDS } from "@/lib/download-reason";
import type { QueryValue } from "@/lib/page-query";
import { first } from "@/lib/page-query";

/** Says why a file did not open. Only fixed sentences: the address chooses one. */
export function DownloadNotice({ reason }: { reason: QueryValue }) {
  const key = first(reason);
  const words = Object.entries(DOWNLOAD_WORDS).find(([name]) => name === key);
  return words ? <p role="alert">{words[1]}</p> : null;
}
