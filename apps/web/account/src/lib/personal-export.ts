import type { PersonalExportRequest } from "@barrelsgd/api-client";

/** The two files of "Download your data" (#2921). */
export type ExportFormat = NonNullable<PersonalExportRequest["format"]>;

const FALLBACK_NAME = "barrels-your-data";
const FILE_NAMED = /filename="([^"]+)"/u;
const SECONDS = /^\d+$/u;

/** The name the API gives the file, or a plain fallback with the right extension. */
export function exportFileName(
  contentDisposition: string | null,
  format: ExportFormat
): string {
  const named = contentDisposition?.match(FILE_NAMED)?.[1];
  return named ?? `${FALLBACK_NAME}.${format}`;
}

const ATTACHMENT = /^attachment\b/iu;

/**
 * Whether an answer is the file that was asked for: the expected type, sent as
 * an attachment. Anything else (a sign-in page, an inline page) is a failure.
 */
export function isExpectedFile(
  format: ExportFormat,
  contentType: string | null,
  contentDisposition: string | null
): boolean {
  const expected = format === "html" ? "text/html" : "application/json";
  const type = contentType?.split(";")[0]?.trim().toLowerCase();
  return (
    type === expected &&
    contentDisposition !== null &&
    ATTACHMENT.test(contentDisposition.trim())
  );
}

function secondsFrom(retryAfter: string | null, now: Date): number | null {
  if (retryAfter === null) return null;
  const value = retryAfter.trim();
  if (SECONDS.test(value)) return Number(value);
  const when = Date.parse(value);
  if (Number.isNaN(when)) return null;
  return (when - now.getTime()) / 1000;
}

/** When the next download is possible, in plain words: "in about 3 hours". */
export function retryInWords(retryAfter: string | null, now: Date): string {
  const seconds = secondsFrom(retryAfter, now);
  if (seconds === null) return "in about a day";
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 1) return "in about a minute";
  if (minutes < 60) return `in about ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours <= 1) return "in about an hour";
  if (hours < 24) return `in about ${hours} hours`;
  return "in about a day";
}

/** Both limits and the retry time for a 429. */
export function limitMessage(retryAfter: string | null, now: Date): string {
  return `You can make 20 requests an hour and five downloads a day. The next one is possible ${retryInWords(retryAfter, now)}.`;
}
