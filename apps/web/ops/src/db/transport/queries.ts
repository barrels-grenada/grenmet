import "server-only";

import {
  transportGetAccess,
  transportGetAccessResponseSchema,
  transportGetCatalogue,
  transportGetCatalogueResponseSchema,
  transportGetCurrentTimetable,
  transportGetCurrentTimetableResponseSchema,
  transportGetTimetableVersion,
  transportGetTimetableVersionResponseSchema,
  transportListRunBoard,
  transportListRunBoardResponseSchema,
  transportListTimetableVersions,
  transportListTimetableVersionsResponseSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { serviceClient } from "@/lib/server-session";

/** Null for what the API does not know; every other failure goes on. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (isAuthApiError(error) && error.status === 404) return null;
    throw error;
  }
}

export async function getTransportAccess() {
  const client = await serviceClient();
  return transportGetAccessResponseSchema.parse(
    await transportGetAccess({ client }).unwrap()
  );
}

export async function getTransportCatalogue() {
  const client = await serviceClient();
  return transportGetCatalogueResponseSchema.parse(
    await transportGetCatalogue({ client }).unwrap()
  );
}

export async function getTimetableVersions() {
  const client = await serviceClient();
  return transportListTimetableVersionsResponseSchema.parse(
    await transportListTimetableVersions({ client }).unwrap()
  );
}

/** The timetable in force today, or null before any has been published. */
export function getCurrentTimetable() {
  return orNull(async () => {
    const client = await serviceClient();
    return transportGetCurrentTimetableResponseSchema.parse(
      await transportGetCurrentTimetable({ client }).unwrap()
    );
  });
}

/** A timetable version, or null when the id doesn't exist. */
export function getTimetableVersion(versionId: number) {
  return orNull(async () => {
    const client = await serviceClient();
    return transportGetTimetableVersionResponseSchema.parse(
      await transportGetTimetableVersion({
        client,
        path: { version_id: versionId },
      }).unwrap()
    );
  });
}

/** The runs of a day; without a day, today's board. */
export async function getRunBoard(day: string | null) {
  const client = await serviceClient();
  return transportListRunBoardResponseSchema.parse(
    await transportListRunBoard({
      client,
      query: day === null ? {} : { day },
    }).unwrap()
  );
}
