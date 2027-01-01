import type {
  CollectionAfterChangeHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeOperationHook,
  GlobalAfterChangeHook,
  PayloadRequest,
} from "payload";
import { APIError } from "payload";
import { isLive } from "./publication-status";
import { isOnSite, time } from "./publication-window";
import type { EditorialSlug } from "./reader-fields";

export const PUBLICATION_ACTIONS = [
  "published",
  "unpublished",
  "scheduled-publish",
  "scheduled-unpublish",
] as const;
export type PublicationAction = (typeof PUBLICATION_ACTIONS)[number];

export interface PublicationEvent {
  action: PublicationAction;
  /** When the change takes effect, for scheduled changes only. */
  scheduledFor: string | null;
}

interface Snapshot {
  publishAt?: unknown;
  status?: unknown;
  unpublishAt?: unknown;
}

const isFuture = (value: unknown, now: Date) =>
  (time(value) ?? 0) > now.getTime();

const scheduled = (
  action: "scheduled-publish" | "scheduled-unpublish",
  at: unknown
): PublicationEvent => ({
  action,
  scheduledFor: new Date(time(at) ?? 0).toISOString(),
});

const UNPUBLISHED: PublicationEvent = {
  action: "unpublished",
  scheduledFor: null,
};

/** What a published item's save changes about when it shows. */
function showChanges(
  before: Snapshot | undefined,
  after: Snapshot,
  now: Date
): PublicationEvent[] {
  const planned = isFuture(after.publishAt, now)
    ? scheduled("scheduled-publish", after.publishAt)
    : null;
  if (!(before && isLive(before)))
    return [planned ?? { action: "published", scheduledFor: null }];
  const wasOn = isOnSite(before, now);
  if (planned) {
    if (wasOn) return [UNPUBLISHED, planned];
    return time(after.publishAt) === time(before.publishAt) ? [] : [planned];
  }
  const on = isOnSite(after, now);
  if (on === wasOn) return [];
  return on ? [{ action: "published", scheduledFor: null }] : [UNPUBLISHED];
}

/**
 * What one save changes for the public site. Going live or coming down is
 * logged when it is saved, whether the status or a date did it; a future
 * show-from or take-off time is logged as a scheduled change instead, with the
 * time it will take effect. A time that passes later is not a save, so it is
 * not logged again.
 */
export function publicationEvents(
  before: Snapshot | undefined,
  after: Snapshot,
  now: Date = new Date()
): PublicationEvent[] {
  if (!isLive(after)) return isLive(before) ? [UNPUBLISHED] : [];
  const events = showChanges(before, after, now);
  if (
    isFuture(after.unpublishAt, now) &&
    time(after.unpublishAt) !== time(before?.unpublishAt)
  ) {
    events.push(scheduled("scheduled-unpublish", after.unpublishAt));
  }
  return events;
}

/**
 * The row as it is stored. A hook's `doc` holds only the fields the request
 * selected, and its `data` is what the request sent, so neither is enough.
 */
const savedRow = async (
  req: PayloadRequest,
  collection: EditorialSlug | "signal-briefs" | "signal-stories",
  id: number | string
) =>
  (await req.payload.findByID({
    collection,
    depth: 0,
    disableErrors: true,
    id,
    overrideAccess: true,
    req,
  })) as unknown as Record<string, unknown> | null;

async function record(
  req: PayloadRequest,
  collection: string,
  titleField: string,
  doc: Record<string, unknown>,
  event: PublicationEvent
) {
  await req.payload.create({
    collection: "publication-log",
    overrideAccess: true,
    req,
    data: {
      action: event.action,
      scheduledFor: event.scheduledFor,
      collection,
      documentId: String(doc.id),
      title: String(doc[titleField] ?? doc.slug ?? doc.id).slice(0, 200),
      actor: req.user?.id ?? null,
    },
  });
}

/**
 * After-save hook for an editorial collection: writes one record per event,
 * in the same transaction, naming the signed-in editor who made the change.
 */
export function recordPublication(
  collection: EditorialSlug | "signal-briefs" | "signal-stories",
  titleField: string
): CollectionAfterChangeHook {
  return async ({ doc, previousDoc, req }) => {
    const saved = await savedRow(req, collection, doc.id);
    if (!saved) return doc;
    for (const event of publicationEvents(previousDoc, saved, new Date())) {
      await record(req, collection, titleField, saved, event);
    }
    return doc;
  };
}

/** Before a delete: removing a published item takes it down, or calls it off. */
export function recordRemoval(
  collection: "signal-briefs" | "signal-stories" | EditorialSlug,
  titleField: string
): CollectionBeforeDeleteHook {
  return async ({ id, req }) => {
    const doc = await savedRow(req, collection, id);
    if (!(doc && isLive(doc))) return;
    const now = new Date();
    if (isOnSite(doc, now) || isFuture(doc.publishAt, now)) {
      await record(req, collection, titleField, doc, UNPUBLISHED);
    }
  };
}

/**
 * Restoring "as a draft" saves a version without changing the item, and these
 * collections have no drafts, so the log and the history would say otherwise.
 */
export const refuseDraftRestore: CollectionBeforeOperationHook = ({
  args,
  operation,
}) => {
  if (operation === "restoreVersion" && (args as { draft?: boolean }).draft)
    throw new APIError("Restore the version itself, not as a draft.", 400);
  return args;
};

/**
 * After-save hook for a global the public site reads: every save changes the
 * site, so each one is recorded, in the same transaction.
 */
export function recordGlobalSave(
  slug: string,
  title: string
): GlobalAfterChangeHook {
  return async ({ doc, req }) => {
    await req.payload.create({
      collection: "publication-log",
      overrideAccess: true,
      req,
      data: {
        action: "published",
        scheduledFor: null,
        collection: slug,
        documentId: slug,
        title,
        actor: req.user?.id ?? null,
      },
    });
    return doc;
  };
}
