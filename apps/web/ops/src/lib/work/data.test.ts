import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  /** The client throws its own error; only the real `send` makes it ours. */
  const answered = async (call: object) => {
    try {
      return await request(call);
    } catch (cause) {
      throw new Error("The client's own error", { cause });
    }
  };
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ body, headers, method, url }) =>
      Response.json(
        await answered({
          body: body === undefined ? undefined : JSON.parse(String(body)),
          key: headers["Idempotency-Key"],
          method,
          path: new URL(url).pathname.replace("/api/v1/workorders/org", ""),
        })
      ),
  });
  const orgRequest: typeof actual.orgRequest = async (
    _token,
    _organisation,
    _parser,
    operation
  ) => {
    try {
      return (await operation(client)) as never;
    } catch (error) {
      throw (error as Error).cause ?? error;
    }
  };
  return { ...actual, orgRequest };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  return { ...actual, membershipFor };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import {
  GIVE_CONFLICT,
  loadMyWork,
  loadOrder,
  TICK_NOT_KEPT,
  WORK_CHANGES,
  WORK_CONFLICT,
} from "@/lib/work/data";
import { WORK_STEPS } from "@/lib/work/inputs";
import { WORK_PAGE, workFormPage } from "@/lib/work/pages";
import { holder, isLate, placeWords } from "@/lib/work/words";

const KEY = "00000000-0000-4000-8000-0000000000aa";
const PHOTO = "00000000-0000-4000-8000-0000000000bb";
const ORDER = "wor_1";
const AT = `/orders/${ORDER}`;

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue({ user_id: "u-me", can: [] });
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

const move = WORK_STEPS.start.parse({ request: KEY, version: "4" });

describe("a step on a work order", () => {
  it.each([
    [
      "start",
      () => WORK_CHANGES.start(move),
      { body: { version: 4 }, method: "POST", path: `${AT}/start` },
    ],
    [
      "finish",
      () => WORK_CHANGES.complete(move),
      { body: { version: 4 }, method: "POST", path: `${AT}/complete` },
    ],
    [
      "close",
      () => WORK_CHANGES.close(move),
      { body: { version: 4 }, method: "POST", path: `${AT}/close` },
    ],
    [
      "send back",
      () =>
        WORK_CHANGES.return(
          WORK_STEPS.return.parse({
            reason: "Dark",
            request: KEY,
            version: "4",
          })
        ),
      {
        body: { reason: "Dark", version: 4 },
        method: "POST",
        path: `${AT}/resume`,
      },
    ],
    [
      "take",
      () => WORK_CHANGES.take(move),
      { body: { version: 4 }, method: "POST", path: `${AT}/take` },
    ],
    [
      "pause",
      () =>
        WORK_CHANGES.pause(
          WORK_STEPS.pause.parse({
            reason: " A part ",
            request: KEY,
            version: "4",
            waiting_until: "",
          })
        ),
      {
        body: { reason: "A part", version: 4 },
        method: "POST",
        path: `${AT}/pause`,
      },
    ],
    [
      "photo",
      () =>
        WORK_CHANGES.photo(
          WORK_STEPS.photo.parse({ file_id: PHOTO, request: KEY })
        ),
      {
        body: { file_id: PHOTO },
        method: "POST",
        path: `${AT}/attachments`,
      },
    ],
  ])("%s goes under the key of its form", async (_, step, call) => {
    await expect(step()("tok", "gaa", ORDER)).resolves.toMatchObject({
      kind: "ok",
    });
    expect(request).toHaveBeenCalledWith({ ...call, key: KEY });
  });

  it.each([
    ["Work order changed. Reload before editing", WORK_CONFLICT],
    ["The work order cannot make that change", WORK_CONFLICT],
    [
      "Complete the required checklist items first",
      "Complete the required checklist items first",
    ],
  ])("says why it was refused: %s", async (detail, message) => {
    request.mockRejectedValue(new OpsApiError(409, detail));
    await expect(
      WORK_CHANGES.complete(move)("tok", "gaa", ORDER)
    ).resolves.toEqual({ kind: "conflict", message });
  });

  it.each([
    ["yes", "2026-12-24T12:00:00Z", "ok"],
    ["yes", null, "conflict"],
    ["no", null, "ok"],
    ["no", "2026-12-24T12:00:00Z", "conflict"],
  ])(
    "compares a tick (%s) with the answer (%s)",
    async (done, done_at, kind) => {
      request.mockResolvedValue({ checks: [{ done_at, id: "chk_1" }] });
      const input = { check: "chk_1", done, opening: "2", request: KEY };
      const said = await WORK_CHANGES.check(WORK_STEPS.check.parse(input))(
        "tok",
        "gaa",
        ORDER
      );
      expect(said).toMatchObject(
        kind === "ok" ? { kind } : { kind, message: TICK_NOT_KEPT }
      );
      expect(request).toHaveBeenCalledWith({
        body: { done: done === "yes", opening: 2 },
        key: KEY,
        method: "PATCH",
        path: `${AT}/checks/chk_1`,
      });
    }
  );

  it("does not keep a tick from before the order was opened again", async () => {
    request.mockRejectedValue(
      new OpsApiError(
        409,
        "The work order was opened again meanwhile. Read it before you tick"
      )
    );
    const input = { check: "chk_1", done: "yes", opening: "1", request: KEY };
    await expect(
      WORK_CHANGES.check(WORK_STEPS.check.parse(input))("tok", "gaa", ORDER)
    ).resolves.toEqual({ kind: "conflict", message: TICK_NOT_KEPT });
  });

  it("gives it to one person, and says it when that person is gone", async () => {
    const input = WORK_STEPS.give.parse({ person: PHOTO, version: "4" });
    const give = () => WORK_CHANGES.give(input)("tok", "gaa", ORDER);
    await expect(give()).resolves.toMatchObject({ kind: "ok" });
    expect(request).toHaveBeenCalledWith({
      body: { assigned_to: PHOTO, version: 4 },
      method: "PATCH",
      path: AT,
    });
    const refused = { kind: "conflict", message: GIVE_CONFLICT };
    request.mockRejectedValue(new OpsApiError(404));
    await expect(give()).resolves.toEqual(refused);
    request.mockRejectedValue(new OpsApiError(409, "The work is done"));
    await expect(give()).resolves.toEqual(refused);
    expect(
      WORK_STEPS.give.safeParse({ person: "", version: "4" }).success
    ).toBe(false);
  });

  it("asks for the people only for somebody who may give work out", async () => {
    await loadOrder("tok", "gaa", ORDER);
    expect(request).toHaveBeenCalledTimes(2);
    request.mockImplementation(({ path }) => {
      if (path === "/assignees") return Promise.reject(new OpsApiError(503));
      return Promise.resolve({
        can: ["workorders.orders.assign"],
        user_id: "u-me",
      });
    });
    // The order can be read all the same.
    await expect(loadOrder("tok", "gaa", ORDER)).resolves.toMatchObject({
      data: { me: { assign: true }, people: null },
      kind: "ok",
    });
  });

  it("is not made from an incomplete form", () => {
    expect(WORK_STEPS.start.safeParse({ version: "4" }).success).toBe(false);
    expect(WORK_STEPS.start.safeParse({ request: KEY }).success).toBe(false);
    expect(WORK_STEPS.note.safeParse({ request: KEY, text: " " }).success).toBe(
      false
    );
    expect(
      WORK_STEPS.pause.safeParse({ reason: "", request: KEY, version: "1" })
        .success
    ).toBe(false);
  });
});

describe("the list", () => {
  it.each([
    [["workorders.orders.close"], true],
    [[], false],
  ])(
    "asks for finished work only for who may close it (%j)",
    async (can, asks) => {
      request.mockImplementation(({ path }) =>
        path === "/me"
          ? { can, user_id: "u-me" }
          : { count: 0, data: [], page: 1, size: 50 }
      );
      const loaded = await loadMyWork("tok", "gaa");
      if (loaded.kind !== "ok") throw new Error(loaded.kind);
      expect(loaded.data.finished !== null).toBe(asks);
      expect(request).toHaveBeenCalledTimes(asks ? 4 : 3);
    }
  );
});

describe("the words of a work order", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const due_at = "2026-12-24T11:00:00Z";

  it("call it late as FastAPI does", () => {
    expect(isLate({ due_at, status: "waiting" }, now)).toBe(true);
    expect(isLate({ due_at, status: "done" }, now)).toBe(false);
    expect(isLate({ due_at: null, status: "open" }, now)).toBe(false);
    const later = "2026-12-24T13:00:00Z";
    expect(isLate({ due_at: later, status: "open" }, now)).toBe(false);
  });

  it("say it when the place is left out", () => {
    expect(placeWords("Not given")).toBe("No place given");
    expect(placeWords("Apron 2")).toBe("Apron 2");
  });

  it("say who has it", () => {
    const none = { assigned_to: null, team: null };
    expect(holder({ ...none, assigned_to: "u-me" }, "u-me")).toBe("Yours");
    expect(
      holder({ ...none, assigned_to: "u2", assigned_to_name: "Ada" }, "u-me")
    ).toBe("With Ada");
    expect(holder({ ...none, team: "Electric" }, "u-me")).toBe("Team Electric");
    expect(holder(none, "u-me")).toBeNull();
  });
});

describe("the page of a form", () => {
  it("is known for a notice and for sign-in", () => {
    expect(workFormPage("gaa", "work/wor_1/start")).toBe("/gaa/work/wor_1");
    expect(workFormPage("gaa", "inspections")).toBeNull();
    expect(WORK_PAGE.test("/gaa/work/wor_1")).toBe(true);
    expect(WORK_PAGE.test("/gaa/work/wor_1/start")).toBe(false);
  });
});
