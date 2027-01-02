import { z } from "zod";
import { changesOf, orNull, required } from "@/lib/fleet/inputs";
import { requestId, STALE_FORM } from "@/lib/once";

const REASON = 500;
const NAME = 120;
const id = z.uuid(STALE_FORM);
const day = z.iso.date("Choose a date");
const revision = z.coerce.number(STALE_FORM).int().nonnegative();
/** A tick; the hidden field of what the page showed is "on" or empty. */
const tick = z
  .enum(["on", ""])
  .optional()
  .transform((ticked) => ticked === "on");
const CODE = /^[A-Za-z0-9._/-]+$/u;
const code = (missing: string) =>
  required(missing, 40).regex(
    CODE,
    "Use only letters, digits, dots, dashes, underscores and slashes"
  );
const SIZE_NUMBER = /^\d{1,8}(?:\.\d{1,2})?$/u;
const SIZE =
  "Enter a size greater than zero in square metres, or leave it blank.";

const unit = {
  code: code("Give the unit its code"),
  kind: z.enum(
    ["office", "shop", "counter", "storage", "cargo", "land", "other"],
    "Choose the kind of unit"
  ),
  name: required("Give the unit a name", 160),
  place: required("Say where the unit is", 200),
  site: required("Give the site", 120),
  size_m2: z
    .string(SIZE)
    .refine(
      (given) => given === "" || (SIZE_NUMBER.test(given) && Number(given) > 0),
      SIZE
    )
    .transform((given) => (given === "" ? null : Number(given))),
};
export const newUnitSchema = z.object({
  ...unit,
  size_m2: unit.size_m2.default(null),
});
export const changeUnitSchema = withId({ ...unit, in_use: tick });
export const removeSchema = z.object({ unit_id: id });

const company = {
  activity: required("Say what the company does", 240),
  company_name: required("Give the name of the company", 200),
};
export const newCompanySchema = z.object(company);
export const changeCompanySchema = withId({ ...company, active: tick });

/** The changed fields of a record, with its id beside them. */
function withId<T extends Record<string, z.ZodType>>(details: T) {
  return z.looseObject({ record: id }).transform((form, context) => {
    const changes = changesOf(details).safeParse(form);
    if (changes.success) return { ...changes.data, record: form.record };
    context.addIssue({
      code: "custom",
      message: changes.error.issues[0]?.message ?? STALE_FORM,
      path: changes.error.issues[0]?.path,
    });
    return z.NEVER;
  });
}

const email = z
  .union([z.literal(""), z.email("Check the email address").max(254)], {
    error: "Check the email address",
  })
  .transform((given) => given || null);
const contact = z.object({
  email,
  name: required("Give each contact a name", NAME),
  phone: orNull(40),
  role: required("Say what each contact does at the company", NAME),
});

const PERSON = /^name\.(\d{1,2})$/u;
const PARTS = ["name", "role", "email", "phone"] as const;

/** Rows of `name.0`, `role.0` and so on. An emptied row takes the person off. */
export const contactsSchema = z
  .looseObject({ record: id, revision })
  .transform((form, context) => {
    const now: Record<string, unknown> = form;
    const contacts: z.output<typeof contact>[] = [];
    for (const field of Object.keys(now)) {
      const [, row] = PERSON.exec(field) ?? [];
      if (!row) continue;
      const typed = Object.fromEntries(
        PARTS.map((part) => [part, String(now[`${part}.${row}`] ?? "").trim()])
      );
      if (Object.values(typed).every((text) => text === "")) continue;
      const read = contact.safeParse(typed);
      if (!read.success) {
        context.addIssue({
          code: "custom",
          message: read.error.issues[0]?.message ?? STALE_FORM,
        });
        return z.NEVER;
      }
      contacts.push(read.data);
    }
    return { contacts, record: form.record, revision: form.revision };
  });

export const draftSchema = z
  .object({
    end_date: day,
    notice_days: z.coerce
      .number("Give the notice in days")
      .int("Give whole days")
      .min(0, "Give the notice in days")
      .max(36_500, "Give at most 36,500 days"),
    request: requestId,
    start_date: day,
    tenant_id: z.uuid("Choose the company"),
    unit_id: z.uuid("Choose the unit"),
  })
  .refine((form) => form.start_date < form.end_date, {
    message: "The end date must follow the start date",
  });

export const nothingSchema = z.object({});
export const endSchema = z.object({ reason: orNull(REASON) });

export const documentSchema = z
  .object({
    expiry_date: z
      .union([z.literal(""), day], { error: "Choose a date" })
      .optional()
      .transform((given) => given || null),
    kind: z.enum(
      ["agreement", "insurance", "other"],
      "Choose the kind of document"
    ),
    photo_ids: z.uuid("Add a photo of the document first"),
  })
  .refine((form) => form.kind !== "insurance" || form.expiry_date, {
    message: "Give the last day of the insurance",
  });
export const withdrawSchema = z.object({
  document_id: id,
  reason: required("Say why the document is withdrawn", REASON),
});

export const itemSchema = z
  .object({
    description: required("Say what it is", 160),
    issued_to: required("Say who gets it", NAME),
    kind: z.enum(["key", "equipment"], "Choose key or equipment"),
    number: z
      .union([z.literal(""), code("Give the number")])
      .optional()
      .transform((given) => given || null),
    quantity: z.coerce
      .number("Say how many")
      .int("Give a whole number")
      .min(1, "Say how many")
      .max(1_000_000, "That is too many"),
    request: requestId,
  })
  .refine((form) => form.kind !== "key" || form.number, {
    message: "A key needs its number",
  })
  .refine((form) => !form.number || form.quantity === 1, {
    message: "Hand out numbered items one at a time",
  });
export const itemBackSchema = z.object({ item_id: id });
export const itemLostSchema = z.object({
  item_id: id,
  reason: required("Say what happened", REASON),
});

export const checkStartSchema = z
  .object({
    kind: z.enum(["move-in", "move-out"], STALE_FORM),
    template_id: z
      .union([z.literal(""), z.uuid()], { error: STALE_FORM })
      .optional()
      .transform((given) => given || null),
  })
  .refine((form) => form.kind === "move-out" || form.template_id, {
    message: "Choose the list for the check",
  });

const LINE = /^condition\.(\d{1,3})$/u;
const line = z.object({
  area: required(STALE_FORM, NAME),
  condition: required("Record the condition of every item", NAME),
  item: required(STALE_FORM, 160),
  note: orNull(REASON),
});

/** Rows of `area.0`, `item.0`, `condition.0` and `note.0`, in the order of the list. */
export const checkSaveSchema = z
  .looseObject({ check_id: id, revision })
  .transform((form, context) => {
    const now: Record<string, unknown> = form;
    const rows = Object.keys(now)
      .flatMap((field) => LINE.exec(field)?.[1] ?? [])
      .sort((a, b) => Number(a) - Number(b));
    const lines = z
      .array(line)
      .min(1, STALE_FORM)
      .safeParse(
        rows.map((row) => ({
          area: now[`area.${row}`],
          condition: now[`condition.${row}`],
          item: now[`item.${row}`],
          note: now[`note.${row}`],
        }))
      );
    if (!lines.success) {
      context.addIssue({
        code: "custom",
        message: lines.error.issues[0]?.message ?? STALE_FORM,
      });
      return z.NEVER;
    }
    return {
      check_id: form.check_id,
      lines: lines.data,
      revision: form.revision,
    };
  });

export const checkConfirmSchema = z
  .object({
    check_id: id,
    officer: required("Give the name of the officer", NAME),
    representative: required(
      "Give the name of the person from the company",
      NAME
    ),
    revision,
  })
  .refine(
    (form) => form.officer.toLowerCase() !== form.representative.toLowerCase(),
    { message: "Give the names of two different people" }
  );

/** One line for each item: the area, a colon, the item. */
export const listSchema = z
  .object({
    lines: required("Write the items of the list", 60_000),
    name: required("Give the list a name", NAME),
  })
  .transform(({ lines, name }, context) => {
    const read = lines
      .split("\n")
      .map((text) => text.trim())
      .filter(Boolean)
      .map((text) => {
        const [area = "", ...rest] = text.split(":");
        return { area: area.trim(), item: rest.join(":").trim(), text };
      });
    const seen = new Set<string>();
    const twice = read.find(({ area, item }) => {
      const key = JSON.stringify([area, item]);
      return seen.has(key) || !seen.add(key);
    });
    const bad = read.find(
      ({ area, item }) =>
        !(area && item) || area.length > NAME || item.length > 160
    );
    if (bad || read.length > 200) {
      context.addIssue({
        code: "custom",
        message: bad
          ? `Write each line as "Area: item". Check this one: ${bad.text.slice(0, 80)}`
          : "A list has at most 200 items",
      });
      return z.NEVER;
    }
    if (twice) {
      context.addIssue({
        code: "custom",
        message: `Write each item once in its area. This one is there twice: ${twice.text.slice(0, 80)}`,
      });
      return z.NEVER;
    }
    return { lines: read.map(({ area, item }) => ({ area, item })), name };
  });
