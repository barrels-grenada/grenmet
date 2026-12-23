import type { CapAlertPublicView } from "@barrelsgd/api-client";
import {
  hasEnded,
  hasStarted,
  partsInEffect,
  partsStandingIn,
} from "@barrelsgd/gms/warning-parts";
import type { FeedResult } from "@/lib/feed-client";

type ReadAlert = (
  identifier: string
) => Promise<FeedResult<CapAlertPublicView>>;

/**
 * The ids of the parts that show before their own start: an Update may not leave a
 * place without the warning it had (`partsStandingIn`). Only an Update with a part
 * still to start needs a read, of the warning that it replaced; what people saw then
 * can itself be an Update that showed early, so the chain is followed. An Update also
 * names messages that were replaced before (#913): only the one that ended when this
 * Update was published counts, both hold that instant.
 */
export async function findStandingIn(
  alerts: readonly CapAlertPublicView[],
  now: Date,
  read: ReadAlert
): Promise<ReadonlySet<string>> {
  const found = await Promise.all(
    alerts.map((alert) => standingInOf(alert, now, read, []))
  );
  return new Set(found.flat());
}

async function standingInOf(
  update: CapAlertPublicView,
  at: Date,
  read: ReadAlert,
  later: readonly string[]
): Promise<string[]> {
  const info = update.info ?? [];
  const waiting = info.filter(
    (part) => !(hasStarted(part, at) || hasEnded(part, at))
  );
  if (
    update.msg_type !== "Update" ||
    waiting.length === 0 ||
    later.includes(update.identifier)
  ) {
    return [];
  }
  const path = [...later, update.identifier];
  const found = await Promise.all(
    (update.references ?? []).map(async ({ identifier }) => {
      const earlier = await read(identifier);
      if (earlier.status === "unavailable") {
        // Not known, so no warning is taken off the page because a read failed.
        return waiting;
      }
      if (
        earlier.status === "not-found" ||
        !earlier.data.expired_at ||
        earlier.data.expired_at !== update.published_at
      ) {
        return [];
      }
      const replacedAt = new Date(earlier.data.expired_at);
      const early = await standingInOf(earlier.data, replacedAt, read, path);
      return partsStandingIn(
        info,
        partsInEffect(earlier.data.info, replacedAt, new Set(early)),
        replacedAt
      );
    })
  );
  return found.flat().map((part) => part.id);
}
