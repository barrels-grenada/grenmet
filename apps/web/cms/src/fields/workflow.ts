import type {
  CollectionBeforeChangeHook,
  CollectionBeforeValidateHook,
  Field,
} from "payload";
import { APIError } from "payload";
import { canPublish, staffField } from "../access";
import { isLive, PUBLISHED } from "../lib/publication-status";
import { time } from "../lib/publication-window";

/**
 * Review before publication: authors submit ("Ready for review") and only a
 * holder of `publishKey` publishes. Shared by every editorial collection.
 */
export function enforceReview(publishKey: string): CollectionBeforeChangeHook {
  return ({ data, originalDoc, req }) => {
    if (!req.user) throw new APIError("Sign in to edit content.", 403);
    if (data.status === PUBLISHED) {
      if (!canPublish(req.user, publishKey))
        throw new APIError(
          "You do not have permission to publish in this section.",
          403
        );
      if (originalDoc?.status !== "review" && !isLive(originalDoc))
        throw new APIError(
          "Submit the content for review before publishing.",
          400
        );
    }
    return data;
  };
}

/** A show-from time in the future starts the item's date; otherwise now. */
export function firstPublishedAt(
  publishAt: unknown,
  now: Date = new Date()
): string {
  const from =
    typeof publishAt === "string" && publishAt ? new Date(publishAt) : null;
  return from && from.getTime() > now.getTime()
    ? from.toISOString()
    : now.toISOString();
}

/**
 * A show-from or take-off time: empty, or a time in a year that the database and
 * the server both read the same way.
 */
export function checkSiteTime(value: unknown): true | string {
  if (value === null || value === undefined || value === "") return true;
  const at = time(value);
  if (at === null) return "Give a date and time.";
  const year = new Date(at).getUTCFullYear();
  return year >= 2000 && year <= 9999 ? true : "Give a year from 2000 to 9999.";
}

/** The take-off time must come after the show-from time when both are set. */
export function checkTakeOff(
  unpublishAt: unknown,
  publishAt: unknown
): true | string {
  const checked = checkSiteTime(unpublishAt);
  if (checked !== true) return checked;
  const until = time(unpublishAt);
  const from = time(publishAt);
  return until === null || from === null || until > from
    ? true
    : "Take it off after the time it shows from.";
}

/**
 * The name saved on a post: the one the API gives for the signed-in person, or null
 * when they have none to show. Never their username or email address.
 */
export function authorNameOf(user: unknown): string | null {
  const name = (user as { shownName?: unknown } | null | undefined)?.shownName;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

export const stampPublication: CollectionBeforeValidateHook = ({
  data,
  operation,
  originalDoc,
  req,
}) => {
  if (!data) return data;
  // What is checked is what is stored.
  for (const name of ["publishAt", "unpublishAt"] as const) {
    const at = time(data[name]);
    if (at !== null) data[name] = new Date(at).toISOString();
  }
  if (!data.publishedAt && data.status === PUBLISHED)
    data.publishedAt = firstPublishedAt(data.publishAt);
  data.author = operation === "create" ? req.user?.id : originalDoc?.author;
  // Who wrote it. Staff-only here, like the author; the public feed shows it.
  data.authorName =
    operation === "create" ? authorNameOf(req.user) : originalDoc?.authorName;
  return data;
};

export const workflowFields: Field[] = [
  {
    name: "status",
    type: "select",
    required: true,
    defaultValue: "draft",
    index: true,
    options: [
      { label: "Draft", value: "draft" },
      { label: "Ready for review", value: "review" },
      { label: "Published", value: PUBLISHED },
    ],
    admin: {
      position: "sidebar",
      description:
        "Save as Ready for review. An editor with this section's permission publishes.",
    },
  },
  {
    name: "publishedAt",
    type: "date",
    index: true,
    admin: {
      position: "sidebar",
      description: "Set when first published; used for ordering and the URL.",
    },
  },
  {
    name: "publishAt",
    type: "date",
    label: "Show on the site from",
    validate: (value: unknown) => checkSiteTime(value),
    admin: {
      position: "sidebar",
      date: { pickerAppearance: "dayAndTime" },
      description:
        "Optional. Published items show from this time. Leave empty to show as soon as it is published.",
    },
  },
  {
    name: "unpublishAt",
    type: "date",
    label: "Take off the site at",
    admin: {
      position: "sidebar",
      date: { pickerAppearance: "dayAndTime" },
      description:
        "Optional. The item leaves the site at this time and stays in the CMS.",
    },
    validate: (
      value: unknown,
      { siblingData }: { siblingData?: { publishAt?: unknown } }
    ) => checkTakeOff(value, siblingData?.publishAt),
  },
  {
    name: "authorName",
    type: "text",
    label: "Shown as the author",
    admin: {
      readOnly: true,
      position: "sidebar",
      description:
        "The author's first and last name, shown on the site. Without both, the site shows Grenada Meteorological Service.",
    },
    // Readers get it through the public feed only, which checks it (lib/author-name.ts).
  },
  {
    name: "author",
    type: "relationship",
    relationTo: "users",
    required: true,
    admin: { readOnly: true, position: "sidebar" },
    access: { read: staffField },
  },
  // Payload adds this field when it is missing. It is listed so that who reads it follows
  // the same rule as the other fields (lib/reader-fields.ts).
  {
    name: "createdAt",
    type: "date",
    index: true,
    label: ({ t }) => t("general:createdAt"),
    admin: { disableBulkEdit: true, hidden: true },
  },
];
