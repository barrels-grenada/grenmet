import "server-only";

import type { GmsProLatestMetar, GmsProWarning } from "@barrelsgd/api-client";
import type { OverviewProps } from "@/components/overview";
import {
  GuidanceApiError,
  getCatalogue,
  getLatestMetar,
  getLatestTafs,
  getMeteogram,
  getWarnings,
} from "@/lib/api";
import { pickHomePoint, summariseRun } from "@/lib/overview";
import { reportError } from "@/lib/report-error";

/**
 * Everything the overview shows, fetched in parallel. Each section fails on
 * its own: a failed call becomes a short note on that section, never a broken
 * page. Unexpected (non-API) errors still throw to the error boundary.
 */
export async function loadOverview(
  accessToken: string,
  organisationId: string,
  now: number = Date.now()
): Promise<OverviewProps> {
  const [guidance, tafs, metar, warnings] = await Promise.all([
    loadGuidance(accessToken, organisationId, now),
    loadSection(
      "taf",
      async () => (await getLatestTafs(accessToken, organisationId)).data
    ),
    loadSection<GmsProLatestMetar>("metar", () =>
      getLatestMetar(accessToken, organisationId)
    ),
    loadSection<readonly GmsProWarning[]>(
      "warnings",
      async () => (await getWarnings(accessToken, organisationId)).data
    ),
  ]);
  return { ...guidance, metar, now, tafs, warnings };
}

/**
 * One section's call. Any failure (API error, timeout, network error, a
 * response that fails its schema) becomes null so the other sections still
 * render; the error is reported with the section name only.
 */
async function loadSection<T>(
  section: string,
  read: () => Promise<T>
): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    reportError(error, `gmsdash-overview-${section}`);
    return null;
  }
}

async function loadGuidance(
  accessToken: string,
  organisationId: string,
  now: number
): Promise<Pick<OverviewProps, "guidanceNote" | "run" | "summary">> {
  const none = (guidanceNote: string) => ({
    guidanceNote,
    run: null,
    summary: null,
  });
  try {
    const catalogue = await getCatalogue(accessToken, organisationId);
    const point = pickHomePoint(catalogue.points);
    const model = catalogue.models[0];
    if (!(point && model)) {
      return none("No model guidance is set up for this organisation yet.");
    }
    const meteogram = await getMeteogram(
      accessToken,
      organisationId,
      point.key,
      model.key
    );
    const summary = summariseRun(meteogram.series, now);
    if (summary.hours.length === 0) {
      return none(
        "The latest stored model run has no steps from now on. A newer run appears a few hours after each model cycle."
      );
    }
    return {
      guidanceNote: null,
      run: {
        attribution: meteogram.attribution,
        label: meteogram.label,
        pointName: meteogram.point.name,
        runTime: meteogram.run_time,
      },
      summary,
    };
  } catch (error) {
    if (error instanceof GuidanceApiError && error.status === 404) {
      return none(
        "No model run has been stored for this point yet. Runs appear a few hours after each model cycle."
      );
    }
    reportError(error, "gmsdash-overview-guidance");
    return none(
      "Model guidance could not be loaded just now. Try again in a moment."
    );
  }
}
