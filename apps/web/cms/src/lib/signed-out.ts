import type { Endpoint, SanitizedConfig } from "payload";

/**
 * What a signed-out request may ask of a collection or a global: list, count and open
 * what the read rules give it, get a picture's file, and ask who is signed in. Staff
 * sign in with their Barrels account (`app/auth`), never through Payload's own forms.
 */
const SIGNED_OUT = new Set([
  "get /",
  "get /count",
  "get /:id",
  "get /file/:filename",
  "get /init",
  "get /me",
  "post /logout",
  "post /refresh-token",
]);

const forStaff = (endpoint: Endpoint): Endpoint => ({
  ...endpoint,
  handler: (req) =>
    req.user
      ? endpoint.handler(req)
      : Response.json(
          { errors: [{ message: "Sign in to do this." }] },
          { status: 401 }
        ),
});

/**
 * Refuses every other signed-out request before Payload looks anything up, so the answer
 * is the same whether a record exists or not. It runs on the finished config, because
 * Payload adds endpoints and collections of its own; a new one is for staff until it is
 * listed here.
 */
export function limitSignedOut(config: SanitizedConfig): SanitizedConfig {
  for (const item of [...config.collections, ...config.globals])
    if (item.endpoints)
      item.endpoints = item.endpoints.map((endpoint) =>
        SIGNED_OUT.has(`${endpoint.method} ${endpoint.path}`)
          ? endpoint
          : forStaff(endpoint)
      );
  return config;
}
