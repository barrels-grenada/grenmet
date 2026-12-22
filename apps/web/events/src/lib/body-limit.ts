/**
 * Largest request body the Events Worker accepts (#2351), 2 MiB. Forms and server actions carry small text fields; images go straight to storage with a presigned PUT, not through the Worker.
 */
export const EVENTS_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
