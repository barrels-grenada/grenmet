import "server-only";

import {
  findingPageSchema,
  inspectionsListFindings,
} from "@barrelsgd/api-client";
import { orgRequest } from "@/lib/api";
import type { PlaceAsked } from "@/lib/inspections/finding-words";
import { load } from "@/lib/org-calls";

export const FINDINGS_ON_PAGE = 50;

/**
 * The findings that are not solved, the worst first and then the oldest. FastAPI
 * keeps the order, and leaves out what this person may not read.
 */
export function loadFindings(
  token: string,
  slug: string,
  { page, place }: { page: number; place: PlaceAsked }
) {
  return load(token, slug, (orgId) =>
    orgRequest(token, orgId, findingPageSchema, (client) =>
      inspectionsListFindings({
        client,
        query: {
          open_only: true,
          page,
          size: FINDINGS_ON_PAGE,
          ...(place.kind === "at" ? { location: place.name } : {}),
          ...(place.kind === "none" ? { no_location: true } : {}),
        },
      }).unwrap()
    )
  );
}
