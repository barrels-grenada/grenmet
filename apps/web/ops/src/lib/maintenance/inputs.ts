import {
  workOrderAssetCreateSchema,
  workOrderScheduleCreateSchema,
  workOrderScheduleUpdateSchema,
  workOrderTemplateCreateSchema,
} from "@barrelsgd/api-client";
import { z } from "zod";

const trim = (value: unknown) =>
  typeof value === "string" ? value.trim() : value;
const active = z.enum(["yes", "no"]).transform((value) => value === "yes");
const requiredAssetFields = {
  name: z.preprocess(trim, workOrderAssetCreateSchema.shape.name),
  kind: z.preprocess(trim, workOrderAssetCreateSchema.shape.kind),
  place: z.preprocess(trim, workOrderAssetCreateSchema.shape.place),
  note: z.preprocess(
    (value) => trim(value) || null,
    workOrderAssetCreateSchema.shape.note
  ),
};

export const assetCreate = z.object({
  ...requiredAssetFields,
  code: z.preprocess(trim, workOrderAssetCreateSchema.shape.code),
});
export const assetUpdate = z.object({
  ...requiredAssetFields,
  in_service: z.union([active, z.literal("keep").transform(() => undefined)]),
});
export const scheduleCreate = workOrderScheduleCreateSchema
  .pick({
    template_id: true,
    asset_id: true,
    every: true,
    unit: true,
    first_due: true,
  })
  .strip()
  .extend({
    asset_id: z.string().min(1, "Choose an asset.").max(100),
    every: z.preprocess(Number, workOrderScheduleCreateSchema.shape.every),
    first_due: workOrderScheduleCreateSchema.shape.first_due.refine(
      (day) => day >= "0001-01-01" && day <= "9900-12-31",
      "Choose a valid first date."
    ),
  });
export const scheduleUpdate = workOrderScheduleUpdateSchema
  .strip()
  .extend({ active });
export const templateCreate = z.object({
  title: z.preprocess(trim, workOrderTemplateCreateSchema.shape.title),
  description: z.preprocess(
    trim,
    workOrderTemplateCreateSchema.shape.description
  ),
});
