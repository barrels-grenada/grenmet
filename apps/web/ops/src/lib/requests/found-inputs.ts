import { z } from "zod";
import {
  EXPIRED_ITEM_FORM,
  requestId,
  retryWindowEnded,
  STALE_FORM,
  writer,
} from "@/lib/once";
import { CATEGORIES } from "@/lib/requests/words";

/** The forms of the found items (#1892). The lengths are those of FastAPI. */

const words = z.string().transform((v) => v.replace(/\r\n?/gu, "\n").trim());
const text = (min: number, max: number, message: string) =>
  words.pipe(
    z.string().min(min, message).max(max, `Keep it to ${max} characters`)
  );

const description = text(3, 500, "Describe the item");
const placeFound = text(2, 200, "Say where it was found");
const storagePlace = text(1, 120, "Say where it is kept");
const CATEGORY = Object.keys(CATEGORIES) as [
  keyof typeof CATEGORIES,
  ...(keyof typeof CATEGORIES)[],
];

export const newItemSchema = z.object({
  request: requestId.unwrap(),
  opened_at: z.iso
    .datetime(EXPIRED_ITEM_FORM)
    .refine(
      (openedAt) =>
        !retryWindowEnded(openedAt) && Date.parse(openedAt) <= Date.now(),
      EXPIRED_ITEM_FORM
    ),
  writer,
  category: z.enum(CATEGORY, "Choose what kind of item it is"),
  description,
  found_on: z.iso.date("Give the day it was found"),
  place_found: placeFound,
  storage_place: storagePlace,
  airport: z
    .string()
    .max(80, "Choose an airport")
    .optional()
    .transform((v) => v || null),
});
export type NewItem = z.output<typeof newItemSchema>;

const was = z
  .string(STALE_FORM)
  .max(600)
  .transform((v) => v.replace(/\r\n?/gu, "\n").trim());

/** The match the page showed, empty for none: an item matched to another request
 * meanwhile must not be handed over on what was read here. */
export const senderRequestId = z
  .string()
  .regex(/^req_[0-9a-f]{16}$/u, STALE_FORM);
const shownMatch = z.union(
  [z.literal("").transform(() => null), senderRequestId],
  STALE_FORM
);

/** Only what differs from what the form showed is sent, with what it showed: two people
 * can edit two fields, and neither overwrites the other's place on the shelf. */
const edit = z
  .object({
    change: z.literal("edit"),
    writer,
    description,
    place_found: placeFound,
    storage_place: storagePlace,
    was_description: was,
    was_place_found: was,
    was_storage_place: was,
  })
  .transform((form) => {
    const changed = (
      ["description", "place_found", "storage_place"] as const
    ).filter((field) => form[field] !== form[`was_${field}`]);
    const pick = (value: (field: (typeof changed)[number]) => string) =>
      Object.fromEntries(changed.map((field) => [field, value(field)]));
    return {
      change: form.change,
      body: {
        ...pick((field) => form[field]),
        seen: pick((field) => form[`was_${field}`]),
      },
    };
  });

export const changeItemSchema = z.discriminatedUnion("change", [
  edit,
  z.object({
    change: z.literal("match"),
    writer,
    request_id: senderRequestId,
  }),
  z.object({
    change: z.literal("unmatch"),
    writer,
    matched_request_id: senderRequestId,
  }),
  z.object({
    change: z.literal("hand_over"),
    writer,
    matched_request_id: shownMatch,
    origin_request_id: senderRequestId.optional(),
    handed_over_to: text(2, 120, "Write who collected it"),
    identity_checked: z.literal("1", "Check the person's photo ID first"),
  }),
  z.object({
    change: z.literal("dispose"),
    writer,
    note: text(3, 500, "Say what was done with it"),
  }),
]);
export type ChangeItem = z.output<typeof changeItemSchema>;
