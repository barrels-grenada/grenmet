/**
 * Largest request body the GMS Worker accepts (#2351), 2 MiB. Forms, server actions and the public subscribe and request routes carry small JSON or text fields.
 */
export const GMS_BODY_LIMIT_BYTES = 2 * 1024 * 1024;
