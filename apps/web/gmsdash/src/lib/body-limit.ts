/**
 * Largest request body the GMS Dashboard Worker accepts (#2351), 2 MiB. Forms and server actions carry small text fields.
 */
export const GMSDASH_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
