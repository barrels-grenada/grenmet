import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ body, method, url }) =>
      Response.json(
        await request({
          body: body === undefined ? undefined : JSON.parse(String(body)),
          method,
          path: new URL(url).pathname.replace("/api/v1", ""),
        })
      ),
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
  return { ...actual, membershipFor };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import { answerSchema } from "@/lib/inspections/answer";
import {
  addCorrection,
  CORRECTION_SAVED_ALREADY,
  FAULT_WAITS,
  FINISH_CONFLICT,
  finishInspection,
  loadToday,
  NOT_YOURS,
  PAUSE_CONFLICT,
  recordAnswer,
  setPaused,
  startInspection,
} from "@/lib/inspections/data";
import {
  correctionSchema,
  finishInspectionSchema,
  startInspectionSchema,
} from "@/lib/inspections/inputs";
import { INSPECTION_PAGE, inspectionFormPage } from "@/lib/inspections/pages";
import { WHO_DECIDES } from "@/lib/inspections/words";
import { flashValue, noticeFromFlash } from "@/lib/notice";
import { SAVED_ALREADY } from "@/lib/once";

const KEY = "00000000-0000-4000-8000-0000000000aa";
const NOTHING_SAVED = /^Nothing was saved/u;
const TEMPLATE = "itp_0123456789abcdef";
const start = (extra: object = {}) =>
  startInspectionSchema.parse({
    request: KEY,
    template: `${TEMPLATE}.3`,
    ...extra,
  });

beforeEach(() => {
  request.mockReset();
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

it("loads the published checklist of a round beyond the first 100", async () => {
  const missing = { id: TEMPLATE, name: "Zebra lights", published_version: 3 };
  request.mockImplementation(({ path }) => {
    switch (path) {
      case "/inspections/org/me":
        return { can: ["inspections.inspections.write"] };
      case "/inspections/org/places":
        return { data: [] };
      case "/inspections/org/today":
        return {
          occurrences: [{ inspection_id: null, template_id: TEMPLATE }],
        };
      case "/inspections/org/templates":
        return {
          count: 101,
          data: Array.from({ length: 100 }, (_, index) => ({
            id: String(index),
          })),
        };
      case `/inspections/org/templates/${TEMPLATE}`:
        return missing;
      default:
        throw new Error(path);
    }
  });

  await expect(loadToday("tok", "gaa")).resolves.toMatchObject({
    data: { templates: expect.arrayContaining([missing]) },
    kind: "ok",
  });
});

describe("starting an inspection", () => {
  it("sends the version that was shown, under the form's own key", async () => {
    request.mockResolvedValue({ id: "ins_1" });
    const outcome = await startInspection(
      "tok",
      "gaa",
      start({ due_at: "", location: " Apron ", plan_id: "" })
    );
    expect(request).toHaveBeenCalledWith({
      body: {
        client_key: KEY,
        location: "Apron",
        template_id: TEMPLATE,
        template_version: 3,
      },
      method: "POST",
      path: "/inspections/org/inspections",
    });
    expect(outcome).toMatchObject({ kind: "ok", to: "/gaa/inspections/ins_1" });
  });

  it("says so when somebody else started it first", async () => {
    request.mockRejectedValue(new OpsApiError(409, ""));
    await expect(startInspection("tok", "gaa", start())).resolves.toMatchObject(
      { kind: "conflict" }
    );
  });

  it("needs a checklist", () => {
    expect(startInspectionSchema.safeParse({ request: KEY }).success).toBe(
      false
    );
  });
});

describe("recording an answer", () => {
  const ID = "ins_0123456789abcdef";
  const at = "2026-12-24T10:00:00.000Z";
  const lights = { key: "lights", kind: "pass_fail", label: "Edge lights" };
  const record = (extra: object, key = "lights") =>
    recordAnswer(
      "tok",
      "gaa",
      ID,
      answerSchema.parse({
        at,
        criterion: key,
        request: KEY,
        seen: "",
        ...extra,
      })
    );
  function api(answer: () => unknown) {
    request.mockImplementation(({ method }) =>
      method === "GET"
        ? { sections: [{ criteria: [lights], key: "s", title: "S" }] }
        : answer()
    );
  }

  it("sends the key and the time of the press", async () => {
    api(() => ({ replaced: false }));
    await expect(record({ answer: "pass" })).resolves.toMatchObject({
      kind: "ok",
    });
    expect(request).toHaveBeenLastCalledWith({
      body: {
        client_key: KEY,
        client_time: at,
        criterion_key: "lights",
        photo_ids: [],
        result: "pass",
        seen_key: "",
      },
      method: "POST",
      path: `/inspections/org/inspections/${ID}/answers`,
    });
  });

  it("never takes a time in the future, which would outlast every answer", async () => {
    api(() => ({ replaced: false }));
    await record({ answer: "pass", at: "2099-01-01T00:00:00.000Z" });
    const [call] = request.mock.lastCall ?? [];
    expect(Date.parse(call.body.client_time)).toBeLessThanOrEqual(Date.now());
  });

  it("does not claim an answer counts when a later one does", async () => {
    api(() => ({ replaced: true }));
    await expect(record({ answer: "pass" })).resolves.toMatchObject({
      kind: "conflict",
    });
  });

  it("says that it was saved when the key comes with other words", async () => {
    api(() => {
      throw new OpsApiError(409, "This client_key sent a different answer");
    });
    await expect(record({ answer: "pass" })).resolves.toEqual({
      kind: "conflict",
      message: SAVED_ALREADY,
    });
  });

  it("gives back the answer that the page did not show", async () => {
    const theirs = {
      choice: null,
      client_key: "k-ben",
      criterion_key: "lights",
      note: "Closed for works",
      number: null,
      result: "not_applicable",
      text: null,
    };
    let reads = 0;
    const answers = (last: () => unknown) =>
      request.mockImplementation(({ method }) => {
        if (method !== "GET") {
          throw new OpsApiError(409, "This point has another answer by now");
        }
        reads += 1;
        if (reads > 1) return last();
        return { sections: [{ criteria: [lights], key: "s", title: "S" }] };
      });
    const fault = {
      ...theirs,
      client_key: "k-cy",
      needs_decision: true,
      note: "Two lights out",
      result: "fail",
    };
    const old = { ...fault, client_key: "k-old", needs_decision: false };
    answers(() => ({ answers: [theirs], replaced_answers: [old, fault] }));
    await expect(
      record({ answer: "pass", seen: "k-ann" })
    ).resolves.toMatchObject({
      again: {
        answer: theirs,
        faults: [fault],
        now: [
          {
            label: "Edge lights",
            text: "Does not apply here\nClosed for works",
          },
          { label: "Reported too", text: "Fault\nTwo lights out" },
        ],
      },
      kind: "conflict",
      message: NOT_YOURS,
    });
    const [, [write]] = request.mock.calls as [unknown, [{ body: object }]];
    expect(write.body).toMatchObject({ seen_key: "k-ann" });
    // Still "not saved", never "we do not know", when that read fails.
    reads = 0;
    answers(() => {
      throw new OpsApiError(503);
    });
    const outcome = await record({ answer: "pass", seen: "k-ann" });
    expect(outcome).toMatchObject({
      kind: "conflict",
      message: expect.stringMatching(NOTHING_SAVED),
    });
    expect(outcome).not.toHaveProperty("again");
  });

  it("says who decides when the fault is hidden from this person", async () => {
    api(() => {
      throw new OpsApiError(
        409,
        "Somebody who may read this fault has to decide about it"
      );
    });
    await expect(record({ answer: "pass" })).resolves.toEqual({
      kind: "failed",
      message: `Nothing was saved. ${WHO_DECIDES}`,
      refused: true,
    });
  });

  it("names the faults that its page showed", async () => {
    api(() => ({ replaced: false }));
    await record({ answer: "pass", seen: "k-ann", seen_faults: '["k-cy"]' });
    expect(request.mock.lastCall?.[0].body).toMatchObject({
      seen_faults: ["k-cy"],
      seen_key: "k-ann",
    });
  });

  it("refuses a form that does not say what its page showed", () => {
    expect(
      answerSchema.safeParse({ answer: "pass", criterion: "lights" }).success
    ).toBe(false);
  });

  it("writes nothing without a reason or for a point that is not there", async () => {
    api(() => ({ replaced: false }));
    await expect(record({ answer: "not_checked" })).resolves.toMatchObject({
      kind: "failed",
      refused: true,
    });
    await expect(record({ answer: "pass" }, "other")).resolves.toMatchObject({
      kind: "failed",
      refused: true,
    });
    expect(request.mock.calls.map(([call]) => call.method)).toEqual([
      "GET",
      "GET",
    ]);
  });
});

describe("finishing an inspection", () => {
  const signed = finishInspectionSchema.parse({
    answer_keys: '["a","b"]',
    signature_name: " Example Person ",
  });

  it("signs the answers that were seen", async () => {
    request.mockResolvedValue({});
    await expect(
      finishInspection("tok", "gaa", "ins_1", signed)
    ).resolves.toMatchObject({ kind: "ok", to: "/gaa/inspections/ins_1" });
    expect(request.mock.calls[0]?.[0].body).toEqual({
      answer_keys: ["a", "b"],
      signature_name: "Example Person",
    });
  });

  it.each([
    ["The answers are not the ones that were seen", FINISH_CONFLICT],
    ["Still needed: lights (photo), lights (decision)", FAULT_WAITS],
    ["Still needed: lights (photo)", expect.stringContaining("still need")],
  ])("says in words why not: %s", async (detail, message) => {
    request.mockRejectedValue(new OpsApiError(409, detail));
    await expect(
      finishInspection("tok", "gaa", "ins_1", signed)
    ).resolves.toEqual({ kind: "conflict", message });
  });

  it("is refused without a signature or with a broken list", () => {
    for (const form of [
      { answer_keys: "[]", signature_name: " " },
      { answer_keys: "[", signature_name: "A" },
      { answer_keys: "{}", signature_name: "A" },
    ]) {
      expect(finishInspectionSchema.safeParse(form).success).toBe(false);
    }
  });
});

describe("a pause and a correction", () => {
  it("says which of the two is wanted, and that a finished one takes neither", async () => {
    request.mockResolvedValue({});
    await expect(setPaused("tok", "gaa", "ins_1", true)).resolves.toMatchObject(
      { kind: "ok", message: "The inspection is paused." }
    );
    expect(request.mock.calls[0]?.[0].body).toEqual({ paused: true });
    request.mockRejectedValue(
      new OpsApiError(
        409,
        "An inspection that is finished cannot move to in_progress"
      )
    );
    await expect(setPaused("tok", "gaa", "ins_1", false)).resolves.toEqual({
      kind: "conflict",
      message: PAUSE_CONFLICT,
    });
  });

  it("goes on again", async () => {
    request.mockResolvedValue({});
    await expect(
      setPaused("tok", "gaa", "ins_1", false)
    ).resolves.toMatchObject({ kind: "ok" });
    expect(request.mock.calls[0]?.[0].body).toEqual({ paused: false });
  });

  it("goes under the key of its form, for a point or the whole", async () => {
    request.mockResolvedValue({});
    const form = { criterion: "", request: KEY, text: " Light 15 " };
    await expect(
      addCorrection("tok", "gaa", "ins_1", correctionSchema.parse(form))
    ).resolves.toMatchObject({ kind: "ok" });
    expect(request.mock.calls[0]?.[0].body).toEqual({
      client_key: KEY,
      criterion_key: null,
      text: "Light 15",
    });
    request.mockRejectedValue(
      new OpsApiError(409, "This client_key sent another correction")
    );
    await expect(
      addCorrection(
        "tok",
        "gaa",
        "ins_1",
        correctionSchema.parse({ ...form, criterion: "lights" })
      )
    ).resolves.toEqual({
      kind: "conflict",
      message: CORRECTION_SAVED_ALREADY,
    });
    expect(correctionSchema.parse({ ...form, text: "a\r\nb" }).text).toBe(
      "a\nb"
    );
    expect(correctionSchema.safeParse({ ...form, text: " " }).success).toBe(
      false
    );
  });
});

describe("the pages of a form", () => {
  it("are known for a notice and for sign-in", () => {
    expect(inspectionFormPage("gaa", "inspections")).toBe("/gaa/inspections");
    expect(inspectionFormPage("gaa", "inspections/ins_1/answer")).toBe(
      "/gaa/inspections/ins_1"
    );
    expect(inspectionFormPage("gaa", "inspections/ins_1/correction")).toBe(
      "/gaa/inspections/ins_1"
    );
    expect(inspectionFormPage("gaa", "other")).toBeNull();
    expect(INSPECTION_PAGE.test("/gaa/inspections/ins_1")).toBe(true);
    expect(inspectionFormPage("gaa", "inspections/ins_1/finish")).toBe(
      "/gaa/inspections/ins_1/finish"
    );
    expect(INSPECTION_PAGE.test("/gaa/inspections/ins_1/finish")).toBe(true);
    expect(INSPECTION_PAGE.test("/gaa/inspections/ins_1/x")).toBe(false);
    expect(noticeFromFlash(flashValue("ok", "inspection-start"))).toMatchObject(
      { good: true }
    );
  });
});
