import { z } from "zod";
import { orNull, required } from "@/lib/fleet/inputs";
import { STALE_FORM } from "@/lib/once";

const AMOUNT = "Write the amount like 1200.50";
/** Commas only between thousands: "12,50" could mean cents. */
const TYPED = /^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/u;
/** The most FastAPI takes, in cents. */
const MOST = 100_000_000_000;

/** Typed money to cents, without sums on fractions. */
const amount = z
  .string(AMOUNT)
  .trim()
  .regex(TYPED, AMOUNT)
  .transform((typed) => {
    const [whole = "", part = ""] = typed.replaceAll(",", "").split(".");
    return Number(whole + part.padEnd(2, "0"));
  })
  .pipe(z.number().max(MOST, "That amount is too large"));

const fields = {
  basis: z.enum(
    ["budgeted", "substitute"],
    "Choose whether the budget has this item"
  ),
  budget_line: orNull(100),
  budget_year: z.coerce
    .number("Give the year of the budget")
    .int("Give the year of the budget")
    .min(2000, "Give the year of the budget")
    .max(2200, "Give the year of the budget"),
  budgeted: amount,
  currency: z.enum(["XCD", "USD", "EUR", "GBP"], "Choose the currency"),
  details: orNull(1000),
  item: required("Say what you ask for", 200),
  replaces_item: orNull(200),
  requested: amount.refine((cents) => cents > 0, {
    message: "The amount you ask for must be more than nothing",
  }),
  substitute_reason: orNull(500),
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

/** The amounts under FastAPI's names. */
const wire = <T extends Fields>({ budgeted, requested, ...form }: T) => ({
  ...form,
  budgeted_amount_minor: budgeted,
  requested_amount_minor: requested,
});

export const askSchema = z
  .object({ ...fields, request: z.uuid(STALE_FORM) })
  .refine(named, NAMED)
  .transform(wire);
export const changeSchema = z
  .object({ ...fields, ...seen })
  .refine(named, NAMED)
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
export const receiveSchema = z.object({ note: orNull(100) });
