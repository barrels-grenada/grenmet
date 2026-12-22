/**
 * Largest request body the Admin Worker accepts (#2351), 2 MiB. Forms and server actions carry small text fields (Next's default is 1 MB).
 */
export const ADMIN_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
