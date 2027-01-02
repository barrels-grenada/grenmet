import type {
  WorkOrderAssetPublic,
  WorkOrderSchedulePublic,
} from "@barrelsgd/api-client";
import {
  workOrderAssetCreateSchema,
  workOrderScheduleCreateSchema,
  workOrderTemplateCreateSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId } from "@/lib/once";

const trim = (value: unknown) =>
  typeof value === "string" ? value.trim() : value;
const active = z.enum(["yes", "no"]).transform((value) => value === "yes");
const version = z.coerce.number().int().min(1).max(2_147_483_647);
const request = requestId.unwrap();

export const assetFormValues = (asset: WorkOrderAssetPublic) => ({
  name: asset.name,
  kind: asset.kind,
  place: asset.place,
  note: asset.note ?? "",
  in_service: asset.in_service ? "yes" : "no",
});

export const scheduleFormValues = (schedule: WorkOrderSchedulePublic) => ({
  asset_id: schedule.asset_id ?? "",
  template_id: schedule.template_id,
  place: schedule.place ?? "",
  first_due: schedule.first_due,
  every: String(schedule.every),
  unit: schedule.unit,
});
const original = z.string().transform((text, ctx): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "Read the record again before editing.",
    });
    return z.NEVER;
  }
});

function changedFields<T extends object>(changes: T, before: Partial<T>) {
  return Object.fromEntries(
    Object.entries(changes).filter(
      ([key, value]) => value !== before[key as keyof T]
    )
  );
}

const assetFields = z.object({
  name: z.preprocess(trim, workOrderAssetCreateSchema.shape.name),
  kind: z.preprocess(trim, workOrderAssetCreateSchema.shape.kind),
  place: z.preprocess(trim, workOrderAssetCreateSchema.shape.place),
  note: z.preprocess(
    (value) => trim(value) || null,
    workOrderAssetCreateSchema.shape.note
  ),
});
export const assetCreate = assetFields.extend({
  code: z.preprocess(trim, workOrderAssetCreateSchema.shape.code),
  request,
});
export const assetUpdate = assetFields
  .extend({
    in_service: z.union([active, z.literal("keep").transform(() => undefined)]),
    original: original.pipe(
      assetFields.extend({ in_service: active.optional() })
    ),
    version,
  })
  .transform(({ original: before, version: seen, in_service, ...changes }) => ({
    ...changedFields(changes, before),
    in_service: in_service === before.in_service ? undefined : in_service,
    version: seen,
  }));
const fields = workOrderScheduleCreateSchema.strip().extend({
  asset_id: z
    .string()
    .max(100)
    .transform((value) => value || null),
  place: z
    .string()
    .trim()
    .max(200)
    .transform((value) => value || undefined),
  every: z.preprocess(Number, workOrderScheduleCreateSchema.shape.every),
  first_due: workOrderScheduleCreateSchema.shape.first_due.refine(
    (day) => day >= "0001-01-01" && day <= "9900-12-31",
    "Choose a valid first date."
  ),
});
export const scheduleCreate = fields
  .extend({ request })
  .refine(
    (body) => body.asset_id || body.place,
    "Choose an asset or enter a place."
  );
const scheduleEdit = fields
  .extend({
    step: z.literal("edit"),
    original: original.pipe(fields),
    version,
  })
  .refine(
    ({ place }) => Boolean(place),
    "Enter a place. A schedule’s place cannot be cleared."
  );
export const scheduleUpdate = z
  .discriminatedUnion("step", [
    scheduleEdit,
    z.object({ step: z.enum(["pause", "resume"]), version }),
    z.object({
      step: z.literal("end"),
      confirm: z.literal(
        "yes",
        "Confirm that the schedule should end permanently."
      ),
      version,
    }),
  ])
  .transform((body) => {
    if (body.step !== "edit") return body;
    const { step, original: before, version: seen, ...changes } = body;
    return { ...changedFields(changes, before), step, version: seen };
  });
export const templateCreate = z.object({
  title: z.preprocess(trim, workOrderTemplateCreateSchema.shape.title),
  description: z.preprocess(
    trim,
    workOrderTemplateCreateSchema.shape.description
  ),
  request,
});

export function unchangedPatch({
  version: _version,
  step,
  ...fields
}: {
  version: number;
  step?: string;
}) {
  return (
    (step === undefined || step === "edit") &&
    Object.values(fields).every((value) => value === undefined)
  );
}

export function unchangedEdit(data: FormData) {
  if (!data.has("original")) return false;
  const input = data.has("in_service") ? assetUpdate : scheduleUpdate;
  const parsed = input.safeParse(Object.fromEntries(data));
  return parsed.success && unchangedPatch(parsed.data);
}
