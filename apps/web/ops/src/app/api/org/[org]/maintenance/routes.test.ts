import { workOrderMeSchema } from "@barrelsgd/api-client";
import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  orgRequest: vi.fn(),
  membershipFor: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "test", userId: "writer" }),
}));
vi.mock("@/lib/actions", async (original) => ({
  ...(await original<typeof import("@/lib/actions")>()),
  membershipFor: api.membershipFor,
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  orgRequest: api.orgRequest,
}));

import { OpsApiError } from "@/lib/api";
import { assetUpdate, scheduleUpdate } from "@/lib/maintenance/inputs";
import { POST } from "./[kind]/[id]/route";

const origin = "https://ops.test";
const asset = { name: " Pump ", kind: "Pump", place: "Workshop", note: "" };
const original = JSON.stringify(asset);
const request = "00000000-0000-4000-8000-000000000001";
const schedule = {
  request,
  place: "",
  asset_id: "asset_1",
  template_id: "template_1",
  every: "3",
  unit: "months",
  first_due: "2027-01-31",
};
const actionTests = [
  {
    kind: "assets",
    id: "new",
    key: "assets.create",
    body: { ...asset, code: "PUMP-1", request },
    to: "/example/assets/saved",
  },
  {
    kind: "assets",
    id: "asset_1",
    key: "assets.update",
    body: { ...asset, original, in_service: "no", version: "2" },
    to: "/example/assets/saved",
  },
  {
    kind: "schedules",
    id: "new",
    key: "schedules.create",
    body: schedule,
    to: "/example/schedules",
  },
  {
    kind: "schedules",
    id: "schedule_1",
    key: "schedules.update",
    body: { step: "pause", version: "2" },
    to: "/example/schedules/schedule_1/edit",
  },
  ...[
    { step: "resume", version: "2" },
    { step: "end", version: "2", confirm: "yes" },
    {
      ...schedule,
      place: "Workshop",
      step: "edit",
      version: "2",
      original: JSON.stringify(schedule),
      every: "4",
    },
  ].map((body) => ({
    kind: "schedules",
    id: "schedule_1",
    key: body.step === "end" ? "schedules.end" : "schedules.update",
    body,
    to: "/example/schedules/schedule_1/edit",
  })),
  {
    kind: "templates",
    id: "new",
    key: "templates.create",
    body: { title: "Test pump", description: "", request },
    to: "/example/schedules/new",
  },
];

const grants = [
  "assets.read",
  "assets.create",
  "assets.update",
  "templates.read",
  "templates.create",
  "schedules.read",
  "schedules.create",
  "schedules.update",
  "schedules.end",
];

function allow(keys: string[]) {
  api.orgRequest.mockImplementation((_token, _org, schema) =>
    Promise.resolve(
      schema === workOrderMeSchema
        ? { can: keys.map((key) => `workorders.${key}`) }
        : { id: "saved" }
    )
  );
}

function post(kind: string, id: string, body: object, writer = "writer") {
  return POST(
    new Request(`${origin}/api/org/example/maintenance/${kind}/${id}`, {
      method: "POST",
      headers: { origin, host: "ops.test", "content-type": "application/json" },
      body: JSON.stringify({ writer, ...body }),
    }),
    { params: Promise.resolve({ kind, id, org: "example" }) }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  api.membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example" },
  });
  allow(grants);
});

it.each(actionTests)(
  "saves $kind/$id through the organisation boundary",
  async ({ kind, id, body, to }) => {
    const response = await post(kind, id, body);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "ok", to });
    expect(api.orgRequest).toHaveBeenCalledTimes(2);
    expect(api.orgRequest).toHaveBeenLastCalledWith(
      "test",
      "org_1",
      expect.anything(),
      expect.any(Function)
    );
  }
);

it.each(actionTests)(
  "refuses $kind/$id without $key without calling a write",
  async ({ kind, id, key, body }) => {
    allow(grants.filter((grant) => grant !== key));
    const response = await post(kind, id, body);
    expect(response.status).toBe(403);
    expect(api.orgRequest).toHaveBeenCalledTimes(1);
  }
);

it.each([
  { asset_id: "" },
  { template_id: "" },
  { every: "1.5" },
  { every: "1001" },
  { first_due: "2027-02-29" },
  { first_due: "9901-01-01" },
])(
  "rejects an invalid schedule field %j before calling FastAPI",
  async (change) => {
    expect(
      (await post("schedules", "new", { ...schedule, ...change })).status
    ).toBe(422);
    expect(api.orgRequest).not.toHaveBeenCalled();
  }
);

it("refuses a form belonging to another account", async () => {
  expect(
    (
      await post(
        "assets",
        "new",
        { ...asset, code: "PUMP-1", request },
        "other"
      )
    ).status
  ).toBe(403);
  expect(api.orgRequest).not.toHaveBeenCalled();
});

it("does not dispatch an unknown path", async () => {
  expect((await post("templates", "template_1", {})).status).toBe(404);
  expect(api.orgRequest).not.toHaveBeenCalled();
});

it("leaves service state alone when an edit did not request a state change", () => {
  const payload = assetUpdate.parse({
    ...asset,
    in_service: "keep",
    original,
    version: "2",
  });
  expect(JSON.parse(JSON.stringify(payload))).not.toHaveProperty("in_service");
});

it("sends only changed schedule fields and the opened version", () => {
  expect(
    scheduleUpdate.parse({
      ...schedule,
      place: "Workshop",
      step: "edit",
      version: "3",
      original: JSON.stringify({ ...schedule, place: "Workshop" }),
      asset_id: "asset_2",
    })
  ).toEqual({ step: "edit", version: 3, asset_id: "asset_2" });
});

it("refuses an end without the page confirmation", async () => {
  expect(
    (await post("schedules", "schedule_1", { step: "end", version: "2" }))
      .status
  ).toBe(422);
  expect(api.orgRequest).not.toHaveBeenCalled();
});

it("requires a key for each create", async () => {
  for (const { kind, id, body } of actionTests.filter(
    (action) => action.id === "new"
  )) {
    expect((await post(kind, id, { ...body, request: undefined })).status).toBe(
      422
    );
  }
  expect(api.orgRequest).not.toHaveBeenCalled();
});

it("returns the current values and version on a stale edit", async () => {
  api.orgRequest
    .mockResolvedValueOnce({
      can: grants.map((grant) => `workorders.${grant}`),
    })
    .mockRejectedValueOnce(
      new OpsApiError(409, "Record changed. Reload before editing")
    )
    .mockResolvedValueOnce({
      ...schedule,
      id: "schedule_1",
      ended: false,
      active: true,
      version: 4,
      every: 3,
      next_due: "2027-01-31",
      place: "Other workshop",
    });
  const response = await post("schedules", "schedule_1", {
    ...schedule,
    step: "edit",
    version: "2",
    original: JSON.stringify(schedule),
    place: "My bench",
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    kind: "conflict",
    again: {
      seen: "4",
      now: expect.arrayContaining([{ label: "Place", text: "Other workshop" }]),
    },
  });
  expect(api.orgRequest).toHaveBeenCalledTimes(3);
});

it.each([
  { edit: false, end: false },
  { edit: true, end: false },
  { edit: false, end: true },
  { edit: true, end: true },
])(
  "checks the individual step when update=$edit and end=$end",
  async ({ edit, end }) => {
    allow([
      "schedules.read",
      ...(edit ? ["schedules.update"] : []),
      ...(end ? ["schedules.end"] : []),
    ]);
    for (const entry of actionTests.filter(({ id }) => id === "schedule_1")) {
      const response = await post(entry.kind, entry.id, entry.body);
      expect(response.status, entry.key).toBe(
        (entry.key === "schedules.end" ? end : edit) ? 201 : 403
      );
    }
  }
);

it("keeps independent asset edits and returns a version to reapply the person's changes", async () => {
  api.orgRequest
    .mockResolvedValueOnce({
      can: grants.map((grant) => `workorders.${grant}`),
    })
    .mockRejectedValueOnce(
      new OpsApiError(409, "Record changed. Reload before editing")
    )
    .mockResolvedValueOnce({
      ...asset,
      in_service: false,
      version: 4,
      place: "Other workshop",
    });
  const body = {
    ...asset,
    original,
    note: "My note",
    in_service: "keep",
    version: "2",
  };
  const response = await post("assets", "asset_1", body);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    again: {
      seen: "4",
      now: expect.arrayContaining([{ label: "Place", text: "Other workshop" }]),
    },
  });
  expect(
    JSON.parse(JSON.stringify(assetUpdate.parse({ ...body, version: "4" })))
  ).toEqual({ version: 4, note: "My note" });
});

it("refuses a cleared place in a schedule edit before making a write", async () => {
  const response = await post("schedules", "schedule_1", {
    ...schedule,
    step: "edit",
    version: "2",
    original: JSON.stringify({ ...schedule, place: "Workshop" }),
  });
  expect(response.status).toBe(422);
  expect(api.orgRequest).not.toHaveBeenCalled();
});
