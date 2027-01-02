import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { workOrderAssetPublicSchema } from "../src/gen/zod/workOrderAssetPublicSchema.js";
import { workOrderSchedulePublicSchema } from "../src/gen/zod/workOrderSchedulePublicSchema.js";

const SCHEMA_REF = /^#\/components\/schemas\//u;

const schema = JSON.parse(
  readFileSync(
    new URL("../../../apps/api/fastapi/openapi.json", import.meta.url),
    "utf8"
  )
);

it.each([
  "leave-requests",
  "absentee-reports",
  "status-reports",
  "shift-swaps",
  "timesheets",
])("documents a typed 201 success for creating %s", (resource) => {
  const responses = schema.paths[`/api/v1/hr/${resource}`].post.responses;
  expect(responses["200"]).toBeUndefined();
  expect(responses["201"].content["application/json"].schema.$ref).toMatch(
    SCHEMA_REF
  );
});

it("accepts new maintenance fields and requires the current record state", () => {
  const record = {
    created_at: "2028-01-01T00:00:00Z",
    future_field: true,
    id: "a1",
    place: "Hall",
  };
  const asset = { ...record, code: "L1", kind: "Light", name: "Lamp" };
  const schedule = {
    ...record,
    active: true,
    every: 1,
    first_due: "2028-01-31",
    next_due: "2028-01-31",
    template_id: "t1",
    unit: "months",
  };
  expect(
    workOrderAssetPublicSchema.parse({ ...asset, version: 1 }).version
  ).toBe(1);
  expect(workOrderAssetPublicSchema.safeParse(asset).success).toBe(false);
  expect(
    workOrderSchedulePublicSchema.parse({
      ...schedule,
      version: 1,
      ended: false,
    })
  ).toMatchObject({ version: 1, ended: false });
  for (const state of [{ ended: false }, { version: 1 }]) {
    expect(
      workOrderSchedulePublicSchema.safeParse({ ...schedule, ...state }).success
    ).toBe(false);
  }
});
