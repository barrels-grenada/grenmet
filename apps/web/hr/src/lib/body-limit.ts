/**
 * Largest request body HR's Worker accepts (#2351), 2 MiB. Above the API's CSV
 * import limit (`MAX_IMPORT_BYTES`, 1 MiB) and the balance import's 500 KB
 * file; a test keeps it at or above the API limit.
 */
export const HR_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** Largest file HR may put out to read and sign, 8 MiB. */
export const READ_SIGN_FILE_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * The body limit of the two read-and-sign upload pages: the file and its form
 * fields. Below the 10 MB Next.js keeps of a body that passes `proxy.ts`, so a
 * file is refused, never cut short. `next.config.ts` holds the same number for
 * server actions; a test keeps them equal.
 */
export const READ_SIGN_BODY_LIMIT_BYTES = 9 * 1024 * 1024;

const READ_SIGN_UPLOAD = /^\/[^/]+\/read-and-sign\/[^/]+\/?$/u;

/** The cap for one address: larger only where a document is uploaded. */
export function bodyLimitFor(pathname: string): number {
  return READ_SIGN_UPLOAD.test(pathname)
    ? READ_SIGN_BODY_LIMIT_BYTES
    : HR_BODY_LIMIT_BYTES;
}
