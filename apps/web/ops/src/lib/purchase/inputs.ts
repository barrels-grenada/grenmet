import {
  budgetCurrencySchema,
  purchaseDraftSchema,
  purchaseEditSchema,
  purchaseReasonSchema,
  purchaseSeenSchema,
  purchaseSettingsSchema,
  purchaseVoteSchema,
  storesListPurchaseOrdersQuerySchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId } from "@/lib/once";

const MONEY = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/u;
export function cents(text: string) {
  const parts = MONEY.exec(text.trim());
  return parts
    ? Number(parts[1]?.replaceAll(",", "")) * 100 +
        Number((parts[2] ?? "").padEnd(2, "0"))
    : Number.NaN;
}
export const money = (minor: number) =>
  new Intl.NumberFormat("en-GD", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minor / 100);
const integer = z
  .string()
  .regex(/^\d+$/u, "Enter a whole number.")
  .transform(Number);
const request = requestId.unwrap();
const source = z.templateLiteral([z.uuid(), ":", z.uuid()]);
const draft = z.object({
  source,
  asset_id: z.string().trim(),
  supplier: z.string().trim(),
  budget_reference: z.string().trim(),
  budget_year: integer,
  currency: budgetCurrencySchema,
  amount: z.string().transform(cents),
  request,
});

function terms({
  source: selected,
  amount,
  ...fields
}: Omit<z.output<typeof draft>, "request">) {
  const [requisition_id, source_line_id] = selected.split(":");
  return {
    ...fields,
    requisition_id,
    lines: [{ source_line_id, amount_minor: amount }],
  };
}
// Validate the transformed body through a pipe so invalid values remain form errors.
const draftParts = draft.transform(({ request: key, ...input }) => ({
  key,
  body: terms(input),
}));
export const createInput = draftParts.pipe(
  z.object({ key: request, body: purchaseDraftSchema })
);
export const editInput = draft
  .extend({ version: integer })
  .transform(({ request: key, version, ...input }) => ({
    key,
    body: { ...terms(input), version },
  }))
  .pipe(z.object({ key: request, body: purchaseEditSchema }));
const seen = z.object({ version: integer, request });
const seenInput = seen
  .transform(({ request: key, ...body }) => ({ key, body }))
  .pipe(z.object({ key: request, body: purchaseSeenSchema }));
const vote = seen.extend({ round: integer, step: integer });
const withKey = <S extends z.ZodType>(body: S) =>
  z.object({ key: request, body });
export const orderInputs = {
  submit: seenInput,
  withdraw: seenInput,
  approve: vote
    .transform(({ request: key, ...body }) => ({ key, body }))
    .pipe(withKey(purchaseVoteSchema)),
  return: vote
    .extend({ reason: z.string().trim() })
    .transform(({ request: key, ...body }) => ({ key, body }))
    .pipe(withKey(purchaseReasonSchema)),
  reject: vote
    .extend({ reason: z.string().trim() })
    .transform(({ request: key, ...body }) => ({ key, body }))
    .pipe(withKey(purchaseReasonSchema)),
};

const policyRows = z.array(
  z.object({
    name: z.string().trim(),
    minimum: z.string().transform(cents),
    signers: z.array(z.uuid()),
    backups: z.array(z.uuid()),
  })
);
const policyText = z
  .string()
  .transform((text, ctx): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      ctx.addIssue({ code: "custom", message: "Check the approval levels." });
      return z.NEVER;
    }
  })
  .pipe(policyRows);
export const policyInput = z
  .object({
    currency: budgetCurrencySchema,
    version: integer,
    levels: policyText,
  })
  .transform(
    ({ levels, ...rest }): z.input<typeof purchaseSettingsSchema> => ({
      ...rest,
      levels: levels.map(({ minimum, ...level }) => ({
        ...level,
        minimum_minor: minimum,
      })),
    })
  )
  .pipe(purchaseSettingsSchema)
  .superRefine(({ levels }, ctx) => {
    if (
      levels.some((level, index) =>
        index === 0
          ? level.minimum_minor !== 0
          : level.minimum_minor < (levels[index - 1]?.minimum_minor ?? 0)
      )
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Start at zero and put the minimum amounts in ascending order.",
      });
    }
    if (
      levels.some(({ signers, backups }) => {
        const people = [...signers, ...(backups ?? [])];
        return new Set(people).size !== people.length;
      })
    )
      ctx.addIssue({
        code: "custom",
        message: "Choose each person once per level.",
      });
  });

export type OrderQuery = z.output<typeof storesListPurchaseOrdersQuerySchema>;
export function orderQuery(raw: Record<string, string | string[] | undefined>) {
  const { budget_year, mine, waiting_for_me, ...rest } = raw;
  const form = storesListPurchaseOrdersQuerySchema.partial();
  const result = form.safeParse({
    ...rest,
    status: rest.status || undefined,
    asset_id: rest.asset_id || undefined,
    requisition_id: rest.requisition_id || undefined,
    budget_year: budget_year ? Number(budget_year) : undefined,
    mine: mine === "1",
    waiting_for_me: waiting_for_me === "1",
    page: rest.page ? Number(rest.page) : undefined,
    size: undefined,
  });
  return result.success ? result.data : null;
}
