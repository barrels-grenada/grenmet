import "server-only";

import {
  janitorialGetAccess,
  janitorialGetAccessResponseSchema,
  janitorialGetAreaQr,
  janitorialGetAreaQrResponseSchema,
  janitorialGetCatalogue,
  janitorialGetCatalogueResponseSchema,
  janitorialGetShiftBoard,
  janitorialGetShiftBoardResponseSchema,
  janitorialGetShiftOverview,
  janitorialGetShiftOverviewResponseSchema,
  janitorialListGrants,
  janitorialListGrantsResponseSchema,
  janitorialListProblems,
  janitorialListProblemsResponseSchema,
  janitorialListStaff,
  janitorialListStaffResponseSchema,
} from "@barrelsgd/api-client";
import { serviceClient } from "@/lib/server-session";

export async function getJanitorialAccess() {
  const client = await serviceClient();
  return janitorialGetAccessResponseSchema.parse(
    await janitorialGetAccess({ client }).unwrap()
  );
}

/** Catalogue for one site (e.g. "GND") or every site, limited to the user's buildings. */
export async function getJanitorialCatalogue(site?: string) {
  const client = await serviceClient();
  return janitorialGetCatalogueResponseSchema.parse(
    await janitorialGetCatalogue({
      client,
      query: site ? { site } : {},
    }).unwrap()
  );
}

/** The signed path an area's label carries; only for who manages shifts there. */
export async function getJanitorialAreaQr(areaId: number) {
  const client = await serviceClient();
  return janitorialGetAreaQrResponseSchema.parse(
    await janitorialGetAreaQr({ client, path: { area_id: areaId } }).unwrap()
  );
}

/** How the areas of one building stand on the shift that begins on `date`. */
export async function getJanitorialShiftOverview({
  buildingId,
  date,
  shiftPatternId,
}: {
  buildingId: number;
  date: string;
  shiftPatternId: number;
}) {
  const client = await serviceClient();
  return janitorialGetShiftOverviewResponseSchema.parse(
    await janitorialGetShiftOverview({
      client,
      path: { building_id: buildingId },
      query: { date, shiftPatternId },
    }).unwrap()
  );
}

export async function getJanitorialStaff() {
  const client = await serviceClient();
  return janitorialListStaffResponseSchema.parse(
    await janitorialListStaff({ client }).unwrap()
  );
}

/** Problem reports in the caller's buildings, newest first; the API caps `limit` at 200. */
export async function getJanitorialProblems({
  limit,
  offset = 0,
  status,
}: {
  limit: number;
  offset?: number;
  status: "open" | "resolved";
}) {
  const client = await serviceClient();
  return janitorialListProblemsResponseSchema.parse(
    await janitorialListProblems({
      client,
      query: { limit, offset, status },
    }).unwrap()
  );
}

export async function getJanitorialGrants() {
  const client = await serviceClient();
  return janitorialListGrantsResponseSchema.parse(
    await janitorialListGrants({ client }).unwrap()
  );
}

export async function getJanitorialShiftBoard(
  site: string,
  from: string,
  to: string
) {
  const client = await serviceClient();
  return janitorialGetShiftBoardResponseSchema.parse(
    await janitorialGetShiftBoard({
      client,
      query: { from, site, to },
    }).unwrap()
  );
}
