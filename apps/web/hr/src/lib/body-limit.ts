/**
 * Largest request body HR's Worker accepts (#2351), 2 MiB. Above the API's CSV
 * import limit (`MAX_IMPORT_BYTES`, 1 MiB) and the balance import's 500 KB
 * file; a test keeps it at or above the API limit.
 */
export const HR_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** Largest file of an upload page, 8 MiB. */
export const UPLOAD_FILE_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * The body limit of the upload pages: the file and its form fields. Below the
 * 10 MB Next.js keeps of a body that passes `proxy.ts`, so a file is refused,
 * never cut short. `next.config.ts` holds the same number for server actions; a
 * test keeps them equal.
 */
export const UPLOAD_BODY_LIMIT_BYTES = 9 * 1024 * 1024;

/** A document to read and sign, an own document, a document of somebody else. */
const UPLOAD_PAGES = [
  /^\/[^/]+\/read-and-sign\/[^/]+\/?$/u,
  /^\/[^/]+\/me\/documents\/new\/?$/u,
  /^\/[^/]+\/documents\/[^/]+\/new\/?$/u,
];

/** The cap for one address: larger only where a document is uploaded. */
export function bodyLimitFor(pathname: string): number {
  return UPLOAD_PAGES.some((page) => page.test(pathname))
    ? UPLOAD_BODY_LIMIT_BYTES
    : HR_BODY_LIMIT_BYTES;
}
