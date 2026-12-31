import { z } from "zod";
import { orNull, required } from "@/lib/fleet/inputs";
import { STALE_FORM } from "@/lib/once";

/** Commas only between thousands: "12,50" could mean cents. */
const TYPED = /^(?:\d{1,10}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/u;
/** The most FastAPI takes, in cents. */
const MOST = 100_000_000_000;

/** Typed money to cents, without sums on fractions. */
function amount(name: string) {
  const like = `${name}: write it like 1200.50`;
  return z
    .string(like)
    .trim()
    .regex(TYPED, like)
    .transform((typed) => {
      const [whole = "", part = ""] = typed.replaceAll(",", "").split(".");
      return Number(whole + part.padEnd(2, "0"));
    })
    .pipe(z.number().max(MOST, `${name}: that is too large`));
}

const fields = {
  basis: z.enum(
    ["budgeted", "substitute"],
    "Choose whether the budget has this item"
  ),
  budget_line: orNull(100, "the budget line"),
  budget_year: z.coerce
    .number("Give the year of the budget")
    .int("Give the year of the budget")
    .min(2000, "Give the year of the budget")
    .max(2200, "Give the year of the budget"),
  budgeted: amount("Amount in the budget"),
  currency: z.enum(["XCD", "USD", "EUR", "GBP"], "Choose the currency"),
  details: orNull(1000, "the details"),
  item: required("Say what you ask for", 200),
  replaces_item: orNull(200, "the item in the budget"),
  requested: amount("Amount you ask for").refine((cents) => cents > 0, {
    message: "The amount you ask for must be more than nothing",
  }),
  substitute_reason: z
    .string()
    .optional()
    .transform((text) => text?.replace(/\r\n?/gu, "\n"))
    .pipe(orNull(500, "why this one instead")),
};
const seen = {
  revision: z.coerce.number(STALE_FORM).int().positive(),
  round: z.coerce.number(STALE_FORM).int().positive(),
};

type Fields = z.output<z.ZodObject<typeof fields>>;

/** A rule that needs more than one field. */
const named = ({ basis, replaces_item, substitute_reason }: Fields) =>
  basis !== "substitute" || Boolean(replaces_item && substitute_reason);
const NAMED = { message: "Say which item it takes the place of, and why" };
/** FastAPI would leave the two out; what somebody typed is never dropped. */
const unused = ({ basis, replaces_item, substitute_reason }: Fields) =>
  basis === "substitute" || !(replaces_item || substitute_reason);
const UNUSED = {
  message:
    "You wrote about another item but chose that the budget has this one. Choose No, or empty those two fields",
};

/** The amounts under FastAPI's names. */
const wire = <T extends Fields>({ budgeted, requested, ...form }: T) => ({
  ...form,
  budgeted_amount_minor: budgeted,
  requested_amount_minor: requested,
});

export const askSchema = z
  .object({ ...fields, request: z.uuid(STALE_FORM) })
  .refine(named, NAMED)
  .refine(unused, UNUSED)
  .transform(wire);
export const changeSchema = z
  .object({ ...fields, ...seen })
  .refine(named, NAMED)
  .refine(unused, UNUSED)
  .transform(wire);
export const seenSchema = z.object(seen);

const step = {
  round: seen.round,
  step: z.enum(["manager", "director", "general"], STALE_FORM),
};
export const approveSchema = z.object({ ...step, note: orNull(500) });
export const reasonSchema = z.object({
  ...step,
  note: required("Give the reason", 500),
});
export const deputySchema = z.object({
  /** Who the page showed; empty when nobody was named. */
  replaces: z
    .union([z.literal(""), z.uuid()], { error: STALE_FORM })
    .transform((given) => given || null),
  state_key: z
    .string(STALE_FORM)
    .max(64, STALE_FORM)
    .transform((given) => given || null),
  user_id: z.uuid("Choose the deputy"),
});
export const receiveSchema = z.object({ note: orNull(100) });
