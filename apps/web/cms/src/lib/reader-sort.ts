import type { CollectionBeforeOperationHook } from "payload";
import { APIError } from "payload";

const DESCENDING = /^-/u;

/** The fields a signed-out request may sort by; the public feed uses no others. */
const READER_SORTS = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "publishedAt",
  "featuredOrder",
]);

/**
 * Refuses any other sort order on a signed-out request, so staff-only fields cannot
 * shape what readers get. Staff and server-side reads are not limited.
 */
export const limitReaderSort: CollectionBeforeOperationHook = ({
  args,
  overrideAccess,
  req,
}) => {
  const { sort } = args as { sort?: unknown };
  if (overrideAccess || req.user || !sort) return;
  const fields = (Array.isArray(sort) ? sort : [sort])
    .flatMap((value) => String(value).split(","))
    .map((field) => field.trim().replace(DESCENDING, ""));
  if (fields.some((field) => !READER_SORTS.has(field)))
    throw new APIError(`Sort by one of: ${[...READER_SORTS].join(", ")}.`, 400);
};
