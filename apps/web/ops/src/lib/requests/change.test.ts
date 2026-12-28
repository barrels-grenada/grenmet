import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  getSession: async () => ({ accessToken: "tok", userId: OFFICER }),
}));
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
          ...(new Headers(headers).has("Idempotency-Key")
            ? { key: new Headers(headers).get("Idempotency-Key") }
            : {}),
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
import { POST } from "@/app/api/org/[org]/requests/[id]/change/route";
import { OpsApiError } from "@/lib/api";
import { flashValue, noticeFromFlash } from "@/lib/notice";
import { detail, OFFICER } from "@/test/request-fixtures";
import { changeRequest, REQUEST_CONFLICT } from "./change";
import { changeRequestSchema, itemsPrint } from "./inputs";
import { loadInbox } from "./load";
import { REQUEST_PAGE, requestFormPage } from "./pages";

const SEEN = { collected_item_ids: [], found_item_ids: [], history: 1 };
const NOTE_KEY = "a10bcffd-b978-4820-a80c-8ad4496565fa";
const OPENED = new Date().toISOString();
const MISSING_KEY = /still here.*send it again/u;
const EXPIRED_FORM = /notes first/u;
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
    ["start", { assignee_user_id: "" }, "start"],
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
        body:
          step === "start"
            ? { seen: { ...SEEN, assignee_user_id: null } }
            : { ...body, seen: SEEN },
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

  it("sends a bounded item snapshot even when hundreds of items were collected", async () => {
    const ids = Array.from(
      { length: 250 },
      (_, i) => `fnd_${i.toString(16).padStart(16, "0")}`
    );
    const items = itemsPrint({ found_item_ids: ids, collected_item_ids: ids });
    api.mockResolvedValue(detail());
    expect(await change({ change: "start", items })).toMatchObject({
      kind: "ok",
    });
    expect(calls()).toMatchObject([
      {
        body: {
          seen: {
            collected_item_ids: [],
            found_item_ids: [],
            history: 1,
            items_fingerprint: items,
          },
        },
      },
    ]);
    expect(items).toHaveLength(64);
  });

  it("takes and starts a request with one API call using the original view", async () => {
    api.mockResolvedValue(detail({ steps: ["start"], state: "new" }));
    expect(await change({ change: "take" })).toMatchObject({ kind: "ok" });
    expect(calls()).toEqual([
      {
        method: "PUT",
        path: `${BASE}/assignment`,
        body: { take: true, seen: SEEN },
      },
    ]);
  });

  it.each(["start", "take"])(
    "reports uncertainty when %s commits and the response is lost",
    async (step) => {
      let state = "new";
      api.mockImplementation(({ method, body }) => {
        if (method === "GET" || (method === "PUT" && !body.take)) {
          return detail({ steps: ["start"], state: "new" });
        }
        state = "in_progress";
        throw new OpsApiError(502);
      });
      expect(
        await change({ change: step, assignee_user_id: OFFICER })
      ).toMatchObject({
        kind: "unsure",
        message: expect.stringContaining("Look at the page"),
      });
      expect(state).toBe("in_progress");
      expect(calls()).toHaveLength(1);
    }
  );

  it("sends the note's form key to the API", async () => {
    api.mockResolvedValue(detail());
    expect(
      await change({
        change: "note",
        text: "They phoned.",
        request: NOTE_KEY,
        opened_at: OPENED,
      })
    ).toMatchObject({ kind: "ok" });
    expect(calls()).toEqual([
      {
        method: "POST",
        path: `${BASE}/notes`,
        body: { text: "They phoned.", opened_at: OPENED },
        key: NOTE_KEY,
      },
    ]);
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
    [120_000, true],
    [121_000, false],
    [-86_400_000, false],
  ])("validates a note form opened %i ms from now", (offset, accepted) => {
    const now = Date.parse(OPENED);
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const parsed = changeRequestSchema.safeParse({
      change: "note",
      writer: OFFICER,
      request: NOTE_KEY,
      opened_at: new Date(now + offset).toISOString(),
      text: "They phoned.",
    });
    clock.mockRestore();
    expect(parsed.success).toBe(accepted);
  });

  it.each([
    [{ opened_at: OPENED }, MISSING_KEY],
    [
      { opened_at: "2025-01-01T00:00:00.000Z", request: NOTE_KEY },
      EXPIRED_FORM,
    ],
  ])(
    "keeps the text of a plain note post with unusable retry fields %o",
    async (fields, message) => {
      const origin = "https://ops.test";
      const response = await POST(
        new Request(`${origin}/api/org/gaa${BASE}/change`, {
          headers: { host: "ops.test", origin, "x-forwarded-proto": "https" },
          method: "POST",
          body: new URLSearchParams({
            change: "note",
            writer: OFFICER,
            text: "They phoned. <Example>",
            ...fields,
          } as Record<string, string>),
        }),
        { params: Promise.resolve({ org: "gaa", id: ID }) }
      );
      expect(response.status).toBe(422);
      const html = await response.text();
      expect(html).toMatch(message);
      expect(html).toContain("They phoned. &lt;Example&gt;");
      expect(api).not.toHaveBeenCalled();
    }
  );

  it.each([
    [{ change: "decline", answer: " " }, "Write the reason"],
    [{ change: "wait", answer: "why" }, "Write the question"],
    [{ change: "reopen", reason: "" }, "Say why it is opened again"],
    [{ change: "take", seen: "" }, "Reload the page and try again."],
    [
      { change: "note", text: "They phoned", writer: undefined },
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

describe("inbox links", () => {
  it.each([true, false])(
    "uses independent permission checks (items: %s)",
    async (items) => {
      api.mockImplementation(({ path }) => {
        if (path === "/requests") return { count: 0, data: [] };
        if (
          (path === "/found-items" && items) ||
          (path === "/settings" && !items)
        ) {
          return {};
        }
        throw new OpsApiError(403);
      });

      expect(
        await loadInbox("tok", "gaa", { mine: false, page: 1, state: "new" })
      ).toMatchObject({
        kind: "ok",
        data: { canOpenItems: items, canOpenSettings: !items },
      });
    }
  );
});
