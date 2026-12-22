import type { CapAlertPublic } from "@barrelsgd/api-client";
import {
  capAlertPublicSchema,
  capAreaPublicSchema,
  capInfoPublicSchema,
  capReferencePublicSchema,
  capResourcePublicSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";

const noId = { id: true } as const;

/**
 * The part of a warning that is published, as this build of the desk knows it.
 * Both sides of a comparison go through it, so a field that a newer API adds
 * never counts as a change. Row ids are left out because every save renews
 * them, and `sent` because the API sets it when it publishes.
 */
const contentSchema = capAlertPublicSchema
  .pick({
    addresses: true,
    codes: true,
    identifier: true,
    incidents: true,
    msg_type: true,
    note: true,
    restriction: true,
    scope: true,
    sender: true,
    source: true,
    status: true,
  })
  .extend({
    info: z
      .array(
        capInfoPublicSchema.omit(noId).extend({
          areas: z.array(capAreaPublicSchema.omit(noId)).optional(),
          resources: z.array(capResourcePublicSchema.omit(noId)).optional(),
        })
      )
      .optional(),
    references: z.array(capReferencePublicSchema.omit(noId)).optional(),
  });

/** The same text for the same content: keys sorted, empty values left out. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!(value && typeof value === "object")) return value;
  const entries = Object.entries(value)
    .filter(
      ([, item]) =>
        item !== null &&
        item !== undefined &&
        !(Array.isArray(item) && item.length === 0)
    )
    .map(([key, item]) => [key, canonical(item)] as const)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries);
}

function contentOf(alert: CapAlertPublic): string | null {
  const parsed = contentSchema.safeParse(alert);
  return parsed.success ? JSON.stringify(canonical(parsed.data)) : null;
}

export type Comparison = "changed" | "same" | "unreadable";

/**
 * Is the saved warning still the one the page shows? "unreadable" when this
 * build cannot read one of them, which is not a statement about a change.
 */
export function compareContent(
  shown: CapAlertPublic,
  saved: CapAlertPublic
): Comparison {
  const before = contentOf(shown);
  const now = contentOf(saved);
  if (before === null || now === null) return "unreadable";
  return before === now ? "same" : "changed";
}
