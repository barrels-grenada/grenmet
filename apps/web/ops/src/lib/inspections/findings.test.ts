import { beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => vi.fn());
const order = vi.hoisted(() => vi.fn());
const check = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const client = createFetch({
    baseURL: "https://api.test",
    transport: ({ body, method, url }) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/work-order")) {
        return Promise.resolve(order(pathname));
      }
      if (pathname.includes("/findings/fnd_1")) {
        return Promise.resolve(check(method, pathname, body));
      }
      if (pathname.endsWith("/findings")) {
        asked(Object.fromEntries(searchParams));
        return Promise.resolve(Response.json({ count: 0 }));
      }
      // Work orders are off for this organisation.
      return Promise.resolve(
        pathname.includes("workorders")
          ? Response.json({ detail: "Off" }, { status: 403 })
          : Response.json({
              can: ["inspections.findings.read"],
              user_id: "u-me",
            })
      );
    },
  });
  const orgRequest: typeof actual.orgRequest = async (
    _token,
    _organisation,
    _parser,
    operation
  ) => (await operation(client)) as never;
  return { ...actual, orgRequest };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  const organisation = { id: "org_1", name: "Example Airport" };
  return { ...actual, membershipFor: () => Promise.resolve({ organisation }) };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import {
  askForWork,
  CHECK_CONFLICT,
  CLOSED_ALREADY,
  checkFinding,
  findingCheckSchema,
  findingOrderSchema,
  loadFindings,
  ORDER_CONFLICT,
} from "@/lib/inspections/findings";
import { inspectionFormPage } from "@/lib/inspections/pages";

const ORDER_ADDRESS = /\/findings\/fnd_1\/work-order$/u;

beforeEach(() => asked.mockReset());

describe("asking for the open findings", () => {
  it.each([
    [{ kind: "all" as const }, {}],
    [{ kind: "at" as const, name: "Gate 4 & 5" }, { location: "Gate 4 & 5" }],
    [{ kind: "none" as const }, { no_location: "true" }],
  ])("sends the place %j", async (place, query) => {
    await expect(
      loadFindings("tok", "gaa", { page: 3, place })
    ).resolves.toMatchObject({
      data: {
        count: 0,
        may: { check: false, order: false },
        reads: { orders: false, persons: false },
      },
      kind: "ok",
    });
    expect(asked).toHaveBeenCalledWith({
      open_only: "true",
      page: "3",
      size: "50",
      ...query,
    });
  });
});

describe("asking for the work order of a finding", () => {
  const shown = findingOrderSchema.parse({ page: "2", place: "at:Gate 4" });
  const ask = () => askForWork("tok", "gaa", "fnd_1", shown);

  it("comes back to the part of the list that was shown", async () => {
    order.mockReturnValue(Response.json({ status: "work_ordered" }));
    await expect(ask()).resolves.toMatchObject({
      kind: "ok",
      to: "/gaa/inspections/findings?page=2&place=at%3AGate+4",
    });
    expect(order).toHaveBeenCalledWith(expect.stringMatching(ORDER_ADDRESS));
    // Hidden fields that were tampered with lead to the start of the list.
    expect(findingOrderSchema.parse({ page: "x" })).toEqual({
      page: 1,
      place: "",
    });
  });

  it("says it when no order was made", async () => {
    const refused = { kind: "conflict", message: ORDER_CONFLICT };
    // Work orders are off: FastAPI answers 200 and the finding stays open.
    order.mockReturnValue(Response.json({ status: "open" }));
    await expect(ask()).resolves.toEqual(refused);
    order.mockImplementation(() => {
      throw new OpsApiError(409, "A solved finding cannot move");
    });
    await expect(ask()).resolves.toEqual(refused);
  });

  it("is known by its form", () => {
    expect(inspectionFormPage("gaa", "inspections/findings/fnd_1/order")).toBe(
      "/gaa/inspections/findings"
    );
  });
});

describe("saying what a check of a finding showed", () => {
  const input = findingCheckSchema.parse({
    note: " The light works ",
    page: "2",
    place: "none",
    state_key: "as-seen",
  });
  const REFUSED = "A solved finding cannot move to solved";
  /** The write is refused; reading it again gives this. */
  const refusedAt = (now: object) =>
    check.mockImplementation((method = "GET") => {
      if (method === "GET") return Response.json(now);
      throw new OpsApiError(409, REFUSED);
    });
  const solve = () => checkFinding("solve", input)("tok", "gaa", "fnd_1");
  const mine = {
    closed_by: "u-me",
    closing_note: "The light works",
    status: "solved",
  };

  beforeEach(() => check.mockReset());

  it.each([
    ["solve", "solve"],
    ["not-solved", "not-solved"],
  ] as const)("sends %s with its note", async (step, address) => {
    check.mockReturnValue(Response.json({}));
    await expect(
      checkFinding(step, input)("tok", "gaa", "fnd_1")
    ).resolves.toMatchObject({
      kind: "ok",
      to: "/gaa/inspections/findings?page=2&place=none",
    });
    const [method, path, body] = check.mock.calls[0] ?? [];
    expect([method, JSON.parse(String(body))]).toEqual([
      "POST",
      { note: "The light works", state_key: "as-seen" },
    ]);
    expect(path).toContain(`/findings/fnd_1/${address}`);
    expect(
      inspectionFormPage("gaa", `inspections/findings/fnd_1/${step}`)
    ).toBe("/gaa/inspections/findings");
  });

  it("reads as saved when it is sent again after a lost answer", async () => {
    refusedAt(mine);
    await expect(solve()).resolves.toMatchObject({ kind: "ok" });
    refusedAt({
      status: "open",
      work_order_reason: "The light works",
      work_order_status: "not_solved",
    });
    await expect(
      checkFinding("not-solved", input)("tok", "gaa", "fnd_1")
    ).resolves.toMatchObject({ kind: "ok" });
  });

  it.each([
    { closed_by: "u-other" },
    { closing_note: "Something else" },
    { status: "accepted" },
  ])("says that somebody else closed it: %j", async (other) => {
    refusedAt({ ...mine, ...other });
    await expect(solve()).resolves.toEqual({
      kind: "conflict",
      message: CLOSED_ALREADY,
    });
  });

  it("keeps FastAPI's reason while the finding is not closed", async () => {
    refusedAt({ state_key: "as-seen", status: "work_ordered" });
    await expect(solve()).resolves.toEqual({
      kind: "conflict",
      message: REFUSED,
    });
  });

  it("saves nothing from an old page, and says so", async () => {
    // Somebody said "still there" after this page was read.
    refusedAt({
      state_key: "later",
      status: "open",
      work_order_reason: "Dark",
    });
    await expect(solve()).resolves.toEqual({
      kind: "conflict",
      message: CHECK_CONFLICT,
    });
  });

  it("needs a note, and how the finding stood", () => {
    const { note, state_key } = input;
    for (const lacking of [{ note: " ", state_key }, { note }]) {
      expect(findingCheckSchema.safeParse(lacking).success).toBe(false);
    }
  });
});
