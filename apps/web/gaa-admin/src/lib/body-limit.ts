/**
 * Largest request body the GAA Admin Worker accepts (#2351), 26 MiB. An HR
 * document may be 25 MiB (the API's `MAX_DOCUMENT_BYTES`); the extra 1 MiB
 * covers multipart framing. Equal to the proxy route's own limit
 * (`MAX_REQUEST_BYTES`); a test keeps both in step and above the API limit.
 */
export const GAA_ADMIN_BODY_LIMIT_BYTES = 26 * 1024 * 1024;
