import "server-only";

import type { BookingExceptionPublic } from "@barrelsgd/api-client";
import type { BlockBounds } from "@/lib/agenda-blocks";
import { reportError } from "@/lib/report-error";
import { listExceptions } from "@/lib/studio-api";

/**
 * The blocked time for the days on screen: one read per active provider
 * (filtered to the chosen provider). A retired person's old blocks are not
 * read: the API has no organisation-wide exceptions list, and a retired person
 * takes no new blocks. A failed read gives no blocks and says so; the bookings
 * still show. `reportError` records the fault.
 */
export async function loadBlocks(
  accessToken: string,
  organisationId: string,
  providers: { active: boolean; id: string }[],
  providerId: string | undefined,
  bounds: BlockBounds
): Promise<{ blocks: BookingExceptionPublic[]; failed: boolean }> {
  const targets = providers.filter(
    (item) =>
      item.active && (providerId === undefined || item.id === providerId)
  );
  const reads = await Promise.all(
    targets.map((item) =>
      listExceptions(
        accessToken,
        organisationId,
        item.id,
        bounds.startsFrom,
        bounds.endsBefore
      ).catch((error: unknown) => {
        reportError(error, "studio");
        return null;
      })
    )
  );
  return {
    blocks: reads.flatMap((read) => read ?? []),
    failed: reads.some((read) => read === null),
  };
}
