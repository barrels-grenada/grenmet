import "server-only";

import {
  janitorialGetAccessResponseSchema,
  janitorialGetAreaQrResponseSchema,
  janitorialGetCatalogueResponseSchema,
  janitorialGetShiftBoardResponseSchema,
  janitorialGetShiftOverviewResponseSchema,
  janitorialListGrantsResponseSchema,
  janitorialListProblemsResponseSchema,
  janitorialListStaffResponseSchema,
} from "@barrelsgd/api-client";
import type { z } from "zod";
import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getSessionCookieName,
} from "@/lib/auth-config";
import { isBackgroundRender, readSessionCookie } from "@/lib/server-session";

export type {
  JanitorialAccess,
  JanitorialArea,
  JanitorialBuilding,
  JanitorialCatalogue,
  JanitorialGrant,
  JanitorialShiftBoard,
  JanitorialStaffList,
} from "@barrelsgd/api-client";

async function janitorialGet<T extends z.ZodType>(
  path: string,
  schema: T
): Promise<z.infer<T>> {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to view the janitorial portal");
  const response = await fetch(
    new URL(`${getAuthApiPrefix()}/janitorial${path}`, getAuthApiBaseUrl()),
    {
      headers: {
        Cookie: `${getSessionCookieName()}=${encodeURIComponent(secret)}`,
        // A timer's refresh is nobody at work: it must not keep the session
        // open (#2915).
        ...((await isBackgroundRender())
          ? { "x-background-request": "1" }
          : {}),
      },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (!response.ok) throw new Error("Janitorial portal data unavailable");
  return schema.parse(await response.json());
}

export function getJanitorialAccess() {
  return janitorialGet("/access", janitorialGetAccessResponseSchema);
}

/** Catalogue for one site (e.g. "GND") or every site, limited to the user's buildings. */
export function getJanitorialCatalogue(site?: string) {
  return janitorialGet(
    site ? `/catalogue?${new URLSearchParams({ site })}` : "/catalogue",
    janitorialGetCatalogueResponseSchema
  );
}

/** The signed path an area's label carries; only for who manages shifts there. */
export function getJanitorialAreaQr(areaId: number) {
  return janitorialGet(
    `/areas/${areaId}/qr`,
    janitorialGetAreaQrResponseSchema
  );
}

/** How the areas of one building stand on the shift that begins on `date`. */
export function getJanitorialShiftOverview({
  buildingId,
  date,
  shiftPatternId,
}: {
  buildingId: number;
  date: string;
  shiftPatternId: number;
}) {
  return janitorialGet(
    `/buildings/${buildingId}/shift-overview?${new URLSearchParams({
      date,
      shiftPatternId: String(shiftPatternId),
    })}`,
    janitorialGetShiftOverviewResponseSchema
  );
}

export function getJanitorialStaff() {
  return janitorialGet("/staff", janitorialListStaffResponseSchema);
}

/** Problem reports in the caller's buildings, newest first; the API caps `limit` at 200. */
export function getJanitorialProblems({
  limit,
  offset = 0,
  status,
}: {
  limit: number;
  offset?: number;
  status: "open" | "resolved";
}) {
  return janitorialGet(
    `/problems?${new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
      status,
    })}`,
    janitorialListProblemsResponseSchema
  );
}

export function getJanitorialGrants() {
  return janitorialGet("/grants", janitorialListGrantsResponseSchema);
}

export function getJanitorialShiftBoard(
  site: string,
  from: string,
  to: string
) {
  return janitorialGet(
    `/shifts?${new URLSearchParams({ site, from, to })}`,
    janitorialGetShiftBoardResponseSchema
  );
}
