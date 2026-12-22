/**
 * Largest request body the Bookings Worker accepts (#2351), 2 MiB. Forms and server actions carry small text fields; photos go straight to storage with a presigned PUT, not through the Worker.
 */
export const BOOKINGS_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
