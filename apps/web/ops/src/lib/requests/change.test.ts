import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  // The operation runs on a client that hands its call to `api`.
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ method, url, body, headers }) =>
      Response.json(
        await api({
          method,
          path: new URL(url).pathname.replace("/api/v1/requests/org", ""),
          ...(body === undefined ? {} : { body: JSON.parse(String(body)) }),
          ...(new Headers(headers).has("Idempotency-Key")
            ? { key: new Headers(headers).get("Idempotency-Key") }
            : {}),
        })
      ),
  });
  const orgRequest: typeof actual.orgRequest = async (_t, _o, _p, operation) =>
    (await operation(client)) as never;
  return { ...actual, orgRequest };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  return { ...actual, membershipFor };
});

import { createFetch } from "@barrelsgd/api-client";
import { OpsApiError } from "@/lib/api";
import { flashValue, noticeFromFlash } from "@/lib/notice";
import { detail, line, OFFICER } from "@/test/request-fixtures";
import { changeRequest, REQUEST_CONFLICT } from "./change";
import { changeRequestSchema, itemsPrint } from "./inputs";
import { REQUEST_PAGE, requestFormPage } from "./pages";

const SEEN = { collected_item_ids: [], found_item_ids: [], history: 1 };
const AFTER = {
  collected_item_ids: [],
  found_item_ids: ["fnd_a1"],
  history: 2,
};
const ID = "req_00000000000000a1";
const BASE = `/requests/${ID}`;
const NOTE = {
  change: "note",
  request: "a10bcffd-b978-4820-a80c-8ad4496565fa",
  text: "They phoned.",
};
const calls = () => api.mock.calls.map(([call]) => call);
const form = (fields: Record<string, string>) =>
  changeRequestSchema.parse({
    writer: OFFICER,
    seen: "1",
    items: "/",
    ...fields,
  });
const change = (fields: Record<string, string>) =>
  changeRequest("tok", "gaa", ID, form(fields));

beforeEach(() => {
  vi.resetAllMocks();
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

describe("one step on a request", () => {
  it("sends the note with its key and the time the form opened", async () => {
    api.mockResolvedValue(detail());
    const opened_at = new Date().toISOString();
    expect(await change({ ...NOTE, opened_at })).toMatchObject({ kind: "ok" });
    expect(calls()).toEqual([
      {
        method: "POST",
        path: `${BASE}/notes`,
        body: { opened_at, text: NOTE.text },
        key: NOTE.request,
      },
    ]);
  });

  it.each([
    ["start", {}, "start"],
    ["wait", { answer: "Which flight?" }, "wait"],
    ["complete", { answer: "Found it." }, "complete"],
    ["approve", { answer: "Welcome." }, "approve"],
    ["decline", { answer: "Not ours." }, "decline"],
    ["reject", { answer: "No room." }, "reject"],
    ["reopen", { reason: "They wrote again" }, "reopen"],
  ])("%s sends the text and what the page showed", async (step, body, path) => {
    api.mockResolvedValue(detail());
    expect(await change({ change: step, ...body })).toMatchObject({
      kind: "ok",
    });
    expect(calls()).toEqual([
      {
        method: "POST",
        path: `${BASE}/${path}`,
        body: { ...body, seen: SEEN },
      },
    ]);
  });

  it("sends the found items it showed and tells a refusal in words", async () => {
    const items = "fnd_a1,fnd_b2/fnd_b2";
    api.mockRejectedValue(
      new OpsApiError(409, "The request changed after it was read")
    );
    expect(
      await change({ change: "complete", answer: "", items, seen: "3" })
    ).toEqual({ kind: "conflict", message: REQUEST_CONFLICT });
    expect(calls()).toMatchObject([
      {
        body: {
          answer: null,
          seen: {
            collected_item_ids: ["fnd_b2"],
            found_item_ids: ["fnd_a1", "fnd_b2"],
            history: 3,
          },
        },
      },
    ]);
  });

  it.each([16, 36])(
    "sends both full found-item lists with %i-character ID suffixes",
    async (length) => {
      const ids = Array.from(
        { length: 200 },
        (_, index) => `fnd_${String(index).padStart(length, "0")}`
      );
      const items = itemsPrint({
        collected_item_ids: ids,
        found_item_ids: ids,
      });
      api.mockResolvedValue(detail());
      expect(
        await change({ change: "complete", answer: "", items, seen: "3" })
      ).toMatchObject({ kind: "ok" });
      expect(calls()).toMatchObject([
        { body: { seen: { collected_item_ids: ids, found_item_ids: ids } } },
      ]);
    }
  );

  it("takes a request, keeps its team and starts the work in one press", async () => {
    api
      .mockResolvedValueOnce(detail({ team: "Terminal desk" }))
      .mockResolvedValueOnce(
        detail({
          assignee_user_id: OFFICER,
          found_item_ids: ["fnd_a1"],
          history: [line(), line({ action: "assigned" })],
          steps: ["start", "wait"],
        })
      )
      .mockResolvedValueOnce(detail({ state: "in_progress" }));
    expect(await change({ change: "take" })).toMatchObject({ kind: "ok" });
    expect(calls().slice(1)).toEqual([
      {
        method: "PUT",
        path: `${BASE}/assignment`,
        body: {
          assignee_user_id: OFFICER,
          seen: SEEN,
          team: "Terminal desk",
        },
      },
      { method: "POST", path: `${BASE}/start`, body: { seen: AFTER } },
    ]);
  });

  it("does not start for somebody who may only be given it", async () => {
    api.mockResolvedValue(detail({ steps: ["assign", "note"] }));
    await change({ change: "take" });
    expect(calls()).toHaveLength(2);
  });

  it("does not start a request a colleague took over meanwhile", async () => {
    api.mockResolvedValue(
      detail({ assignee_user_id: "another", steps: ["start"] })
    );
    await change({ change: "take" });
    expect(calls()).toHaveLength(2);
  });

  it("says so when it was taken but not started", async () => {
    api
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(
        detail({ assignee_user_id: OFFICER, steps: ["start"] })
      )
      .mockRejectedValueOnce(new OpsApiError(502));
    expect(await change({ change: "take" })).toMatchObject({ kind: "partial" });
  });

  it("keeps the API's sentence, but not one that names states in codes", async () => {
    const refuse = async (detail_: string) => {
      api.mockReset();
      api.mockRejectedValueOnce(new OpsApiError(409, detail_));
      return await change({ change: "approve", answer: "" });
    };
    const own = "Somebody else must decide on your own request";
    expect(await refuse(own)).toEqual({ kind: "conflict", message: own });
    expect(
      await refuse("A request that is done cannot move to declined")
    ).toEqual({ kind: "conflict", message: REQUEST_CONFLICT });
  });
});

describe("what a form may send", () => {
  it.each([
    [{ change: "decline", answer: " " }, "Write the reason"],
    [{ change: "wait", answer: "why" }, "Write the question"],
    [{ change: "reopen", reason: "" }, "Say why it is opened again"],
    [{ change: "take", seen: "" }, "Reload the page and try again."],
    [
      { ...NOTE, opened_at: new Date().toISOString(), writer: undefined },
      "Reload the page and try again.",
    ],
    [{ change: "take", writer: "x" }, "Reload the page and try again."],
  ])("refuses %o", (fields, message) => {
    const parsed = changeRequestSchema.safeParse({
      writer: OFFICER,
      seen: "1",
      items: "/",
      ...fields,
    });
    expect(parsed.error?.issues[0]?.message).toBe(message);
  });

  it("refuses an expired note form", () => {
    const parsed = changeRequestSchema.safeParse({
      ...NOTE,
      opened_at: "2025-01-01T00:00:00.000Z",
      writer: OFFICER,
    });
    expect(parsed.error?.issues[0]?.message).toBe(
      "Check the notes before sending from a fresh form."
    );
  });

  it("reads an empty choice as nobody and no team", () => {
    expect(
      form({ change: "assign", assignee_user_id: "", team: "" })
    ).toMatchObject({ assignee_user_id: null, team: null });
  });
});

describe("the page of a form", () => {
  it("is found again after sign-in and shows the outcome once", () => {
    const page = requestFormPage("gaa", `requests/${ID}/change`);
    expect(page).toBe(`/gaa/requests/${ID}`);
    expect(REQUEST_PAGE.test(page ?? "")).toBe(true);
    expect(requestFormPage("gaa", `requests/${ID}/other`)).toBeNull();
    expect(noticeFromFlash(flashValue("failed", "request-change"))?.text).toBe(
      "That did not go through. Try again. The text you typed was not kept."
    );
  });
});
