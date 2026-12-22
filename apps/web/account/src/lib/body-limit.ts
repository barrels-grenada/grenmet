/**
 * Largest request body the Account Worker accepts (#2351), 6 MiB. A profile photo
 * is sent through the `/api/[...path]` proxy and may be 5 MiB (the API's
 * `MAX_BYTES`); the extra 1 MiB covers multipart framing, so the API's own 413
 * message stays reachable. A test keeps it above the API limit.
 */
export const ACCOUNT_BODY_LIMIT_BYTES = 6 * 1024 * 1024;
