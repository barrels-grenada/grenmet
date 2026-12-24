import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  // The operation runs on a client that hands its call to `api`.
  const client = createFetch({
    baseURL: "https://api.test",
    transport: async ({ method, url, body }) =>
      Response.json(
        await api({
          method,
          path: new URL(url).pathname.replace("/api/v1/requests/org", ""),
          ...(body === undefined ? {} : { body: JSON.parse(String(body)) }),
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
import { changeRequestSchema } from "./inputs";
import { REQUEST_PAGE, requestFormPage } from "./pages";

const COLLEAGUE = "22222222-2222-4222-8222-222222222222";
const ID = "req_00000000000000a1";
const BASE = `/requests/${ID}`;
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
  it.each([
    ["wait", { answer: "Which flight?" }, "wait"],
    ["complete", { answer: "Found it." }, "complete"],
    ["approve", { answer: "Welcome." }, "approve"],
    ["decline", { answer: "Not ours." }, "decline"],
    ["reject", { answer: "No room." }, "reject"],
    ["reopen", { reason: "They wrote again" }, "reopen"],
  ])(
    "%s reads the request first, then sends the text",
    async (step, body, path) => {
      api.mockResolvedValue(detail());
      expect(await change({ change: step, ...body })).toMatchObject({
        kind: "ok",
      });
      expect(calls()).toEqual([
        { method: "GET", path: BASE },
        { method: "POST", path: `${BASE}/${path}`, body },
      ]);
    }
  );

  it("changes nothing after a colleague's step, but does after one's own", async () => {
    const mine = line({ action: "note", actor_user_id: OFFICER });
    const theirs = line({ action: "note", actor_user_id: COLLEAGUE });
    api.mockResolvedValue(detail({ history: [line(), mine, theirs] }));
    const closing = { change: "complete", answer: "" };
    expect(await change(closing)).toEqual({
      kind: "conflict",
      message: REQUEST_CONFLICT,
    });
    expect(calls()).toHaveLength(1);
    api.mockResolvedValue(detail({ history: [line(), mine] }));
    expect(await change(closing)).toMatchObject({ kind: "ok" });
    expect(calls().at(-1)).toMatchObject({ body: { answer: null } });
  });

  it("changes nothing after a found item was matched or handed over", async () => {
    const item = "fnd_00000000000000b2";
    const closing = { change: "decline", answer: "We did not find it." };
    api.mockResolvedValue(detail({ found_item_ids: [item] }));
    expect(await change(closing)).toMatchObject({ kind: "conflict" });
    api.mockResolvedValue(
      detail({ collected_item_ids: [item], found_item_ids: [item] })
    );
    const items = `${item}/`;
    expect(await change({ ...closing, items })).toMatchObject({
      kind: "conflict",
    });
    expect(
      await change({ ...closing, items: `${items}${item}` })
    ).toMatchObject({ kind: "ok" });
  });

  it("takes a request, keeps its team and starts the work in one press", async () => {
    api
      .mockResolvedValueOnce(detail({ team: "Terminal desk" }))
      .mockResolvedValueOnce(detail({ steps: ["start", "wait"] }))
      .mockResolvedValueOnce(detail({ state: "in_progress" }));
    expect(await change({ change: "take" })).toMatchObject({ kind: "ok" });
    expect(calls().slice(1)).toEqual([
      {
        method: "PUT",
        path: `${BASE}/assignment`,
        body: { assignee_user_id: OFFICER, team: "Terminal desk" },
      },
      { method: "POST", path: `${BASE}/start` },
    ]);
  });

  it("does not start for somebody who may only be given it", async () => {
    api.mockResolvedValue(detail({ steps: ["assign", "note"] }));
    await change({ change: "take" });
    expect(calls()).toHaveLength(2);
  });

  it("says so when it was taken but not started", async () => {
    api
      .mockResolvedValueOnce(detail())
      .mockResolvedValueOnce(detail({ steps: ["start"] }))
      .mockRejectedValueOnce(new OpsApiError(502));
    expect(await change({ change: "take" })).toMatchObject({ kind: "partial" });
  });

  it("keeps the API's sentence, but not one that names states in codes", async () => {
    const refuse = async (detail_: string) => {
      api.mockReset();
      api
        .mockResolvedValueOnce(detail())
        .mockRejectedValueOnce(new OpsApiError(409, detail_));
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
