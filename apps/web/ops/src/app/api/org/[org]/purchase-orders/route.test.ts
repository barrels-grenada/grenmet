import type { ClientInstance } from "@barrelsgd/api-client";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ op: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: () =>
    Promise.resolve({ accessToken: "fixture", userId: "writer" }),
}));
vi.mock("@/lib/actions", async (original) => ({
  ...(await original<typeof import("@/lib/actions")>()),
  membershipFor: () =>
    Promise.resolve({ organisation: { id: "fictional-org" } }),
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  orgRequest: (
    _token: string,
    org: string,
    _schema: unknown,
    run: (client: ClientInstance) => Promise<unknown>
  ) => {
    expect(org).toBe("fictional-org");
    return run(fake.op as unknown as ClientInstance);
  },
}));

import { OpsApiError } from "@/lib/api";
import { cents, orderQuery, policyInput } from "@/lib/purchase/inputs";
import { UNKNOWN_ORDER, UNKNOWN_POLICY } from "@/lib/purchase/pages";
import { POST } from "./[id]/[action]/route";

const id = "10000000-0000-4000-8000-000000000001";
const key = "10000000-0000-4000-8000-000000000002";
const signer = "10000000-0000-4000-8000-000000000003";
const seen = { request: key, version: "7", round: "3", step: "2" };
const terms = {
  ...seen,
  source: `${id}:${id}`,
  supplier: "Fictional supplier",
  asset_id: "fictional-asset",
  budget_reference: "fictional-budget",
  budget_year: "2100",
  currency: "XCD",
  amount: "98,765.43",
};
const levels = JSON.stringify([
  { name: "Fictional level", minimum: "0", signers: [signer], backups: [] },
]);
const settings = { currency: "XCD", version: "0", levels };

function post(
  action: string,
  record: string,
  values: object,
  writer = "writer",
  origin = "https://ops.test",
  plain = false
) {
  const body = { ...values, writer };
  return POST(
    new Request(
      `https://ops.test/api/org/example/purchase-orders/${record}/${action}`,
      {
        method: "POST",
        headers: {
          origin,
          host: "ops.test",
          "content-type": plain
            ? "application/x-www-form-urlencoded"
            : "application/json",
        },
        body: plain ? new URLSearchParams(body) : JSON.stringify(body),
      }
    ),
    { params: Promise.resolve({ org: "example", id: record, action }) }
  );
}

beforeEach(() => {
  fake.op.mockReset();
  fake.op.mockResolvedValue({ data: { id } });
});

const writes = [
  ["save", "new", terms, "POST"],
  ["save", id, terms, "PUT"],
  ["submit", id, seen, "POST"],
  ["withdraw", id, seen, "POST"],
  ["approve", id, seen, "POST"],
  ["return", id, { ...seen, reason: "Fictional reason" }, "POST"],
  ["reject", id, { ...seen, reason: "Fictional reason" }, "POST"],
  ["save", "settings", settings, "PUT"],
] as const;

it.each(writes)(
  "routes %s for %s and honors the API's permission",
  async (action, record, body, method) => {
    expect((await post(action, record, body)).status).toBe(201);
    expect(fake.op.mock.calls[0]?.[0].method).toBe(method);
    fake.op.mockRejectedValueOnce(new OpsApiError(403));
    expect((await post(action, record, body)).status).toBe(403);
  }
);

it("sends the version, round and step that were shown", async () => {
  await post("approve", id, seen);
  expect(fake.op.mock.calls[0]?.[0].body).toEqual({
    version: 7,
    round: 3,
    step: 2,
  });
});

it("shows the now-current terms after a stale approval, without retrying", async () => {
  fake.op.mockRejectedValueOnce(new OpsApiError(409)).mockResolvedValueOnce({
    data: {
      id,
      ...terms,
      total_minor: 423,
      version: 8,
      status: "waiting",
      round: 3,
      step: 3,
      supplier: "Changed fictional supplier",
    },
  });
  const response = await post("approve", id, seen);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    kind: "conflict",
    again: {
      now: expect.arrayContaining([
        { label: "Supplier", text: "Changed fictional supplier" },
        { label: "Approval", text: "Round 3, step 3" },
      ]),
    },
  });
  expect(fake.op.mock.calls.map(([call]) => call.method)).toEqual([
    "POST",
    "GET",
  ]);
});

it("keeps the same key after a lost approval and gives changed sends their own key", async () => {
  fake.op.mockRejectedValueOnce(new Error("lost reply"));
  const response = await post("approve", id, seen);
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({
    kind: "unsure",
    message: UNKNOWN_ORDER,
  });
  await post("approve", id, seen);
  await post("approve", id, { ...seen, version: "8" });
  const keys = fake.op.mock.calls.map(
    ([call]) => call.headers["Idempotency-Key"]
  );
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[0]).not.toBe(keys[2]);
});

it("retains a plain approval for an exact repeat, never a settings write", async () => {
  fake.op.mockRejectedValue(new Error("lost reply"));
  const order = await post(
    "approve",
    id,
    seen,
    "writer",
    "https://ops.test",
    true
  );
  expect(await order.text()).toContain("Repeat the same send");
  const policy = await post(
    "save",
    "settings",
    settings,
    "writer",
    "https://ops.test",
    true
  );
  const html = await policy.text();
  expect(html).toContain(UNKNOWN_POLICY);
  expect(html).not.toContain("Repeat the same send");
  expect(
    fake.op.mock.calls[1]?.[0].headers?.["Idempotency-Key"]
  ).toBeUndefined();
});

it("refuses a different browser origin or writer before calling the API", async () => {
  expect(
    (await post("approve", id, seen, "writer", "https://different.test")).status
  ).toBe(403);
  expect((await post("approve", id, seen, "next writer")).status).toBe(403);
  expect(fake.op).not.toHaveBeenCalled();
});

it("does not let a stale policy save or retry automatically", async () => {
  fake.op
    .mockRejectedValueOnce(new OpsApiError(409))
    .mockResolvedValueOnce({ data: null });
  expect((await post("save", "settings", settings)).status).toBe(409);
  expect(fake.op.mock.calls.map(([call]) => call.method)).toEqual([
    "PUT",
    "GET",
  ]);
});

it("reports the existing fresh verification challenge and a disabled route", async () => {
  fake.op.mockRejectedValueOnce(
    new OpsApiError(403, undefined, "step_up_required")
  );
  expect(await (await post("approve", id, seen)).json()).toMatchObject({
    kind: "forbidden",
    code: "step_up_required",
  });
  fake.op.mockRejectedValueOnce(new OpsApiError(404));
  expect((await post("approve", id, seen)).status).toBe(404);
});

it.each(["return", "reject"])("requires a reason for %s", async (action) => {
  expect((await post(action, id, { ...seen, reason: "  " })).status).toBe(422);
  expect(fake.op).not.toHaveBeenCalled();
});

it("parses the payable total without floating-point cents", async () => {
  expect(cents(" 98,765.43 ")).toBe(9_876_543);
  expect(cents("8.9")).toBe(890);
  expect(cents("2,00.123")).toBeNaN();
  await post("save", "new", terms);
  expect(fake.op.mock.calls[0]?.[0].body.lines).toEqual([
    { source_line_id: id, amount_minor: 9_876_543 },
  ]);
});

it("validates every list filter and the approval order", () => {
  expect(
    orderQuery({
      status: "waiting",
      waiting_for_me: "1",
      mine: "1",
      asset_id: "fictional-asset",
      budget_year: "2100",
      requisition_id: id,
      page: "2",
    })
  ).toMatchObject({
    status: "waiting",
    waiting_for_me: true,
    mine: true,
    asset_id: "fictional-asset",
    budget_year: 2100,
    requisition_id: id,
    page: 2,
  });
  expect(orderQuery({ budget_year: "later" })).toBeNull();
  expect(
    policyInput.safeParse({
      ...settings,
      levels: JSON.stringify([
        {
          name: "Fictional wrong",
          minimum: "123.45",
          signers: [signer],
          backups: [signer],
        },
      ]),
    }).success
  ).toBe(false);
});
