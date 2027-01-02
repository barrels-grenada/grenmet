import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  membershipFor: vi.fn(),
}));
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "test", userId: "writer" }),
}));
vi.mock("@/lib/actions", async (original) => ({
  ...(await original<typeof import("@/lib/actions")>()),
  membershipFor: api.membershipFor,
}));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "https://api.test",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import { assetUpdate, scheduleUpdate } from "@/lib/maintenance/inputs";
import { noticeFromFlash } from "@/lib/notice";
import { POST } from "./[kind]/[id]/route";

const origin = "https://ops.test";
const asset = { name: " Pump ", kind: "Pump", place: "Workshop", note: "" };
const original = JSON.stringify(asset);
const fetchMock = vi.fn();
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
    sent: {
      name: "Pump",
      code: "PUMP-1",
      kind: "Pump",
      place: "Workshop",
      note: null,
    },
    to: "/example/assets/saved",
  },
  {
    kind: "assets",
    id: "asset_1",
    key: "assets.update",
    body: {
      ...asset,
      original,
      note: " New note ",
      in_service: "no",
      version: "2",
    },
    sent: { version: 2, in_service: false, note: "New note" },
    to: "/example/assets/saved",
  },
  {
    kind: "schedules",
    id: "new",
    key: "schedules.create",
    body: schedule,
    sent: {
      asset_id: "asset_1",
      template_id: "template_1",
      every: 3,
      unit: "months",
      first_due: "2027-01-31",
    },
    to: "/example/schedules",
  },
  {
    kind: "schedules",
    id: "schedule_1",
    key: "schedules.update",
    body: { step: "pause", version: "2" },
    sent: { version: 2, active: false },
    to: "/example/schedules/schedule_1/edit",
  },
  ...[
    {
      body: { step: "resume", version: "2" },
      sent: { version: 2, active: true },
    },
    {
      body: { step: "end", version: "2", confirm: "yes" },
      sent: { version: 2, ended: true },
    },
    {
      body: {
        ...schedule,
        place: "Workshop",
        step: "edit",
        version: "2",
        original: JSON.stringify(schedule),
        every: "4",
      },
      sent: { version: 2, place: "Workshop", every: 4 },
    },
  ].map(({ body, sent }) => ({
    kind: "schedules",
    id: "schedule_1",
    key: body.step === "end" ? "schedules.end" : "schedules.update",
    body,
    sent,
    to: "/example/schedules/schedule_1/edit",
  })),
  {
    kind: "templates",
    id: "new",
    key: "templates.create",
    body: { title: "Test pump", description: "", request },
    sent: { title: "Test pump", description: "" },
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

const savedId = { id: "saved", created_at: "2027-01-01T00:00:00Z" };
const savedAsset = {
  ...asset,
  ...savedId,
  code: "PUMP-1",
  version: 4,
  in_service: false,
};
const savedSchedule = {
  ...savedId,
  asset_id: schedule.asset_id,
  template_id: schedule.template_id,
  place: "Other workshop",
  first_due: schedule.first_due,
  next_due: schedule.first_due,
  unit: "months",
  every: 3,
  version: 4,
  ended: false,
  active: true,
};
const savedTemplate = { ...savedId, title: "Test pump" };
const prefix = "/api/v1/workorders/org";

function rights(keys: string[]) {
  return Response.json({
    user_id: request,
    can: keys.map((key) => `workorders.${key}`),
  });
}

function allow(keys: string[]) {
  fetchMock.mockImplementation((input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    if (pathname === `${prefix}/me`) return rights(keys);
    if (pathname.startsWith(`${prefix}/assets`))
      return Response.json(savedAsset);
    if (pathname.startsWith(`${prefix}/schedules`))
      return Response.json(savedSchedule);
    if (pathname === `${prefix}/templates`) return Response.json(savedTemplate);
    throw new Error(`Unexpected API call to ${pathname}`);
  });
}

function post(
  kind: string,
  id: string,
  body: object,
  writer = "writer",
  plain = false
) {
  const fields = { writer, ...body };
  return POST(
    new Request(`${origin}/api/org/example/maintenance/${kind}/${id}`, {
      method: "POST",
      headers: {
        origin,
        host: "ops.test",
        ...(!plain && { "content-type": "application/json" }),
      },
      body: plain ? new URLSearchParams(fields) : JSON.stringify(fields),
    }),
    { params: Promise.resolve({ kind, id, org: "example" }) }
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  api.membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example" },
  });
  allow(grants);
});

afterEach(() => vi.unstubAllGlobals());

it.each(actionTests)(
  "sends the exact request for $kind/$id with $body.step",
  async ({ kind, id, body, sent, to }) => {
    const response = await post(kind, id, body);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ kind: "ok", to });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [read, wire] = fetchMock.mock.calls.map(
      ([input, init]) => new Request(input, init)
    );
    if (!(read && wire)) throw new Error("Expected a rights check and a write");
    expect(new URL(read.url).pathname).toBe(`${prefix}/me`);
    expect(read.method).toBe("GET");
    expect(new URL(wire.url).pathname).toBe(
      `${prefix}/${kind}${id === "new" ? "" : `/${id}`}`
    );
    expect(new URL(wire.url).search).toBe("");
    expect(wire.method).toBe(id === "new" ? "POST" : "PATCH");
    expect(wire.headers.get("authorization")).toBe("Bearer test");
    expect(wire.headers.get("x-barrels-organisation")).toBe("org_1");
    expect(wire.headers.get("idempotency-key")).toBe(
      id === "new" ? request : null
    );
    expect(await wire.json()).toEqual(sent);
  }
);

it.each(actionTests)(
  "refuses $kind/$id without $key without calling a write",
  async ({ kind, id, key, body }) => {
    allow(grants.filter((grant) => grant !== key));
    const response = await post(kind, id, body);
    expect(response.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
    expect(fetchMock).not.toHaveBeenCalled();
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
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not dispatch an unknown path", async () => {
  expect((await post("templates", "template_1", {})).status).toBe(404);
  expect(fetchMock).not.toHaveBeenCalled();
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
  expect(fetchMock).not.toHaveBeenCalled();
});

it("requires a key for each create", async () => {
  for (const { kind, id, body } of actionTests.filter(
    (action) => action.id === "new"
  )) {
    expect((await post(kind, id, { ...body, request: undefined })).status).toBe(
      422
    );
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it("returns the current values and version on a stale edit", async () => {
  allow(["schedules.read", "schedules.update"]);
  fetchMock
    .mockResolvedValueOnce(rights(["schedules.read", "schedules.update"]))
    .mockResolvedValueOnce(
      Response.json(
        { detail: "Record changed. Reload before editing" },
        { status: 409 }
      )
    );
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
      fields: { place: "Other workshop", every: "3" },
      now: expect.arrayContaining([
        { label: "Place", text: "Other workshop" },
        { label: "Asset", text: "Asset state unknown" },
        { label: "Template", text: "Template name unavailable" },
      ]),
    },
  });
  expect(fetchMock).toHaveBeenCalledTimes(3);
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
  fetchMock
    .mockResolvedValueOnce(rights(grants))
    .mockResolvedValueOnce(
      Response.json(
        { detail: "Record changed. Reload before editing" },
        { status: 409 }
      )
    )
    .mockResolvedValueOnce(
      Response.json({ ...savedAsset, place: "Other workshop" })
    );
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
      fields: { place: "Other workshop", in_service: "no" },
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
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  [
    "assets",
    "asset_1",
    {
      ...asset,
      original: JSON.stringify({ ...asset, in_service: "yes" }),
      in_service: "yes",
      version: "2",
    },
    "asset-save",
  ],
  [
    "schedules",
    "schedule_1",
    {
      ...schedule,
      place: "Workshop",
      original: JSON.stringify({ ...schedule, place: "Workshop" }),
      step: "edit",
      version: "2",
    },
    "schedule-save",
  ],
] as const)(
  "reports unchanged %s edits in JSON and plain forms without PATCH",
  async (kind, id, body, form) => {
    const json = await post(kind, id, body);
    expect(json.status).toBe(200);
    expect(await json.json()).toEqual({
      kind: "unchanged",
      message: "Nothing was changed.",
    });
    const plain = await post(kind, id, body, "writer", true);
    expect(plain.status).toBe(303);
    expect(plain.headers.get("location")).toContain(
      `/example/${kind}/${id}/edit`
    );
    expect(plain.headers.get("set-cookie")).toContain(`unchanged.${form}`);
    expect(noticeFromFlash(`unchanged.${form}`)).toEqual({
      good: true,
      text: "Nothing was changed.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [input, init] of fetchMock.mock.calls) {
      const wire = new Request(input, init);
      expect(wire.method).toBe("GET");
      expect(new URL(wire.url).pathname).toBe(`${prefix}/me`);
    }
  }
);

it("shows readable conflict values with scripts off and omits unavailable identifiers", async () => {
  const keys = [
    "schedules.read",
    "schedules.update",
    "assets.read",
    "templates.read",
  ];
  fetchMock
    .mockResolvedValueOnce(rights(keys))
    .mockResolvedValueOnce(
      Response.json({ detail: "Record changed." }, { status: 409 })
    )
    .mockResolvedValueOnce(Response.json(savedSchedule))
    .mockResolvedValueOnce(
      Response.json({ ...savedAsset, name: "Pump", in_service: false })
    )
    .mockResolvedValueOnce(
      Response.json({ data: [], count: 0, page: 1, size: 1000, total_pages: 0 })
    );
  const response = await post(
    "schedules",
    "schedule_1",
    {
      ...schedule,
      step: "edit",
      version: "2",
      original: JSON.stringify(schedule),
      place: "My bench",
    },
    "writer",
    true
  );
  const html = await response.text();
  expect(response.status).toBe(409);
  expect(html).toContain("Pump (Retired)");
  expect(html).toContain("Template name unavailable");
  expect(html).toContain("Other workshop");
  expect(html).toContain("My bench");
  expect(html).not.toContain(schedule.asset_id);
  expect(html).not.toContain(schedule.template_id);
});
