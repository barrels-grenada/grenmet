import type { Endpoint, SanitizedConfig } from "payload";

import { gaaNewsOpen } from "./gaa-switch";
import { GAA, staffOf } from "./permissions";
import { publishedWhere } from "./publication-window";

/** Weather and Signal files are public on upload. Only a live cover leaves GAA. */
function fileEndpoint(endpoint: Endpoint): Endpoint {
  return {
    ...endpoint,
    handler: async (req) => {
      const filename = req.routeParams?.filename;
      if (typeof filename !== "string")
        return new Response(null, { status: 404 });
      const file = await req.payload.db.findOne({
        collection: "media",
        where: { and: [{ filename: { equals: filename } }, GAA.files] },
        req,
        select: { id: true },
      });
      if (!file) return endpoint.handler(req);
      if (!staffOf(req.user, GAA)) {
        if (req.user || !(await gaaNewsOpen()))
          return new Response(null, { status: 404 });
        const live = await req.payload.count({
          collection: "gaa-news",
          where: {
            and: [
              { cover: { equals: file.id } },
              ...publishedWhere(new Date()),
            ],
          },
          req,
          overrideAccess: true,
        });
        if (!live.totalDocs) return new Response(null, { status: 404 });
      }
      const response = await endpoint.handler(req);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    },
  };
}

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
      item.endpoints = item.endpoints.map((endpoint) => {
        const key = `${endpoint.method} ${endpoint.path}`;
        if (key === "get /file/:filename" && item.slug === "media")
          return fileEndpoint(endpoint);
        return SIGNED_OUT.has(key) ? endpoint : forStaff(endpoint);
      });
  return config;
}
