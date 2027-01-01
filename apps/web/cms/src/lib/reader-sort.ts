import type { CollectionBeforeOperationHook } from "payload";
import { APIError } from "payload";
import { isCmsStaff, isWeatherStaff } from "./permissions";
import { isFeedRead } from "./reader-fields";

const DESCENDING = /^-/u;

/** The fields a signed-out request may sort by; it can read each of them. */
const READER_SORTS = new Set(["id", "updatedAt", "publishedAt"]);

/**
 * Refuses any other sort order on a signed-out request, so staff-only fields cannot
 * shape what readers get. Staff, the public feeds and server-side reads are not limited.
 */
const limitSortUnless =
  (isStaff: (user: unknown) => boolean): CollectionBeforeOperationHook =>
  ({ args, overrideAccess, req }) => {
    const { sort } = args as { sort?: unknown };
    if (overrideAccess || isStaff(req.user) || isFeedRead(req) || !sort) return;
    const fields = (Array.isArray(sort) ? sort : [sort])
      .flatMap((value) => String(value).split(","))
      .map((field) => field.trim().replace(DESCENDING, ""));
    if (fields.some((field) => !READER_SORTS.has(field)))
      throw new APIError(
        `Sort by one of: ${[...READER_SORTS].join(", ")}.`,
        400
      );
  };

/** For the weather service's collections. */
export const limitReaderSort = limitSortUnless(isWeatherStaff);

/** For Signal's collections and the files both publications keep here. */
export const limitCmsReaderSort = limitSortUnless(isCmsStaff);
