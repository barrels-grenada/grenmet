import type { Endpoint, PayloadRequest } from "payload";

const PATH = "/access/:id?";

/**
 * Payload's "what may I do with this post" lookup, which the admin asks for each post it
 * opens. Here it answers signed-in staff only.
 */
export const staffAccessLookup: Endpoint = {
  method: "post",
  path: PATH,
  handler: (req: PayloadRequest) => {
    if (!req.user)
      return Response.json(
        { errors: [{ message: "Sign in to edit content." }] },
        { status: 401 }
      );
    const slug = String(req.routeParams?.collection);
    const endpoints =
      req.payload.config.collections.find((item) => item.slug === slug)
        ?.endpoints || [];
    // Payload's own endpoint, which comes after this one in the list.
    const lookup = endpoints.find(
      ({ handler, method, path }) =>
        method === "post" &&
        path === PATH &&
        handler !== staffAccessLookup.handler
    );
    if (!lookup) throw new Error(`No access lookup for ${slug}`);
    return lookup.handler(req);
  },
};
