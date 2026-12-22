/**
 * Largest request body HR's Worker accepts (#2351), 2 MiB. Above the API's CSV
 * import limit (`MAX_IMPORT_BYTES`, 1 MiB) and the balance import's 500 KB
 * file; a test keeps it at or above the API limit.
 */
export const HR_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
