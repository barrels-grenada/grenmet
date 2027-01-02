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

import { assetUpdate } from "@/lib/maintenance/inputs";
import { POST } from "./[kind]/[id]/route";

const origin = "https://ops.test";
const asset = { name: " Pump ", kind: "Pump", place: "Workshop", note: "" };
const schedule = {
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
    body: { ...asset, code: "PUMP-1" },
    to: "/example/assets/saved",
  },
  {
    kind: "assets",
    id: "asset_1",
    key: "assets.update",
    body: { ...asset, in_service: "no" },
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
    body: { active: "no" },
    to: "/example/schedules",
  },
  {
    kind: "templates",
    id: "new",
    key: "templates.create",
    body: { title: "Test pump", description: "" },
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
    (await post("assets", "new", { ...asset, code: "PUMP-1" }, "other")).status
  ).toBe(403);
  expect(api.orgRequest).not.toHaveBeenCalled();
});

it("does not dispatch an unknown path", async () => {
  expect((await post("templates", "template_1", {})).status).toBe(404);
  expect(api.orgRequest).not.toHaveBeenCalled();
});

it("leaves service state alone when an edit did not request a state change", () => {
  const payload = assetUpdate.parse({ ...asset, in_service: "keep" });
  expect(JSON.parse(JSON.stringify(payload))).not.toHaveProperty("in_service");
});
