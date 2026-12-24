import { z } from "zod";
import { changesOf, orNull, required } from "@/lib/fleet/inputs";
import { requestId, STALE_FORM } from "@/lib/once";

const LONGEST = 2000;
const request = requestId.unwrap();
const note = orNull(LONGEST).transform((given) => given ?? undefined);
const reason = (missing: string) => required(missing, LONGEST);
/** The last move of the key that the page showed; empty when it never moved. */
const custody = z
  .union([z.literal(""), z.uuid()], { error: STALE_FORM })
  .transform((given) => given || null);

/** A `datetime-local` value read as Grenada time (UTC-4 all year). */
const due = z
  .union(
    [z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u)],
    { error: "Give the date and time" }
  )
  .optional()
  .transform((given) => (given ? `${given}:00-04:00` : null));

/** Who gets the key: a colleague from the list, or a person of another company. */
const holder = z.union(
  [
    z.object({
      holder_user_id: z.uuid("Choose who gets the key"),
    }),
    z.object({
      holder_company: required("Give the company", 160),
      holder_name: required("Give the name", 160),
    }),
  ],
  { error: "Choose a colleague, or give the name and the company" }
);

function holderOf(form: unknown, context: z.RefinementCtx) {
  const who = holder.safeParse(form);
  if (who.success) return who.data;
  const [issue] = who.error.issues;
  context.addIssue({ code: "custom", message: issue?.message ?? STALE_FORM });
  return null;
}

export const signOutSchema = z
  .looseObject({ due_back_at: due, note, request })
  .transform((form, context) => {
    const who = holderOf(form, context);
    if (!who) return z.NEVER;
    const { due_back_at, note: said, request: id } = form;
    return { due_back_at, note: said, request: id, who };
  });

/** At the desk. The date goes along only when it was changed. */
export const handOverSchema = z
  .looseObject({
    custody_id: z.uuid(STALE_FORM),
    due_back_at: due,
    note,
    request,
    "shown.due_back_at": due,
  })
  .transform((form, context) => {
    const who = holderOf(form, context);
    if (!who) return z.NEVER;
    const moved = form.due_back_at !== form["shown.due_back_at"];
    return {
      ...(moved ? { due_back_at: form.due_back_at } : {}),
      custody_id: form.custody_id,
      note: form.note,
      request: form.request,
      who,
    };
  });

export const offerSchema = z.object({
  custody_id: z.uuid(STALE_FORM),
  holder_user_id: z.uuid("Choose a colleague"),
  request,
});

export const replySchema = z.object({
  loan_id: z.uuid(STALE_FORM),
  offer_id: z.uuid(STALE_FORM),
  request,
});

export const custodySchema = z.object({
  custody_id: z.uuid(STALE_FORM),
  note,
  request,
});

/** A return also names the loan that it ends. */
export const takeBackSchema = custodySchema.extend({
  loan_id: z.uuid(STALE_FORM),
});

export const lostSchema = z.object({
  custody_id: custody,
  reason: reason("Say what happened"),
  request,
});

export const retireKeySchema = z.object({
  reason: reason("Say why it is retired"),
});

const details = {
  note: orNull(LONGEST),
  opens: orNull(LONGEST),
  vehicle_id: z
    .union([z.literal(""), z.uuid()], { error: STALE_FORM })
    .optional()
    .transform((given) => given || null),
};

export const newKeySchema = z.object({
  ...details,
  number: required("Give the key its number", 40),
});

export const changeKeySchema = changesOf(details);
