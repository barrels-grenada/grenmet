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
import { POST } from "@/app/api/org/[org]/requests/found-items/route";
import { OpsApiError } from "@/lib/api";
import { foundItem, OFFICER } from "@/test/request-fixtures";
import { addItem, changeItem, ITEM_CONFLICT, loadItem } from "./found";
import { changeItemSchema, newItemSchema } from "./found-inputs";
import { REQUEST_PAGE, requestFormPage } from "./pages";

const ID = "fnd_00000000000000b2";
const ONCE = "33333333-3333-4333-8333-333333333333";
const OPENED = new Date().toISOString();
const REQUEST = "req_00000000000000a1";
const BASE = `/found-items/${ID}`;
const calls = () => api.mock.calls.map(([call]) => call);
const change = (fields: Record<string, string>) =>
  changeItem(
    "tok",
    "gaa",
    ID,
    changeItemSchema.parse({ writer: OFFICER, ...fields })
  );

beforeEach(() => {
  vi.resetAllMocks();
  api.mockResolvedValue(foundItem());
  membershipFor.mockResolvedValue({
    organisation: { id: "org_1", name: "Example Airport" },
  });
});

describe("a found item", () => {
  it("is recorded and opens, to write its reference on the label", async () => {
    const body = {
      category: "bag",
      description: "Blue backpack",
      found_on: "2026-12-22",
      place_found: "Gate 2",
      storage_place: "Shelf 4",
    };
    const result = await addItem(
      "tok",
      "gaa",
      newItemSchema.parse({
        ...body,
        request: ONCE,
        writer: OFFICER,
        opened_at: OPENED,
      })
    );
    expect(result).toMatchObject({
      kind: "ok",
      to: `/gaa/requests/found-items/${ID}`,
    });
    expect(calls()).toEqual([
      {
        method: "POST",
        path: "/found-items",
        body: { ...body, airport: null, opened_at: OPENED },
        key: ONCE,
      },
    ]);
  });

  it("treats a malformed item URL as not found", async () => {
    expect(await loadItem("tok", "gaa", "bad.id")).toEqual({
      kind: "not-found",
    });
    expect(api).not.toHaveBeenCalled();
  });

  it("sends only the fields that were changed, with what was shown", async () => {
    await change({
      change: "edit",
      description: "Blue backpack\r\nred tag",
      was_description: "Blue backpack\nred tag",
      place_found: "Gate 2",
      was_place_found: "Gate 2",
      storage_place: "Safe",
      was_storage_place: "Shelf 4",
    });
    expect(calls()).toEqual([
      {
        method: "PATCH",
        path: BASE,
        body: { storage_place: "Safe", seen: { storage_place: "Shelf 4" } },
      },
    ]);
  });

  it("goes back to the request after a match, where the sender is told", async () => {
    expect(
      await change({ change: "match", request_id: REQUEST })
    ).toMatchObject({ to: `/gaa/requests/${REQUEST}` });
    expect(calls()).toEqual([
      {
        method: "POST",
        path: `${BASE}/match`,
        body: { request_id: REQUEST },
      },
    ]);
  });

  it.each([
    [
      { change: "unmatch", matched_request_id: REQUEST },
      "unmatch",
      { matched_request_id: REQUEST },
    ],
    [{ change: "dispose", note: "Charity" }, "dispose", { note: "Charity" }],
    [
      {
        change: "hand_over",
        handed_over_to: "Jane",
        identity_checked: "1",
        matched_request_id: REQUEST,
        origin_request_id: REQUEST,
      },
      "hand-over",
      {
        handed_over_to: "Jane",
        identity_checked: true,
        matched_request_id: REQUEST,
        origin_request_id: REQUEST,
      },
    ],
  ])("%o", async (fields, path, body) => {
    expect(await change(fields as Record<string, string>)).toEqual({
      kind: "ok",
      message: "The found item is changed.",
    });
    expect(calls()).toEqual([
      { method: "POST", path: `${BASE}/${path}`, body },
    ]);
  });

  it.each([
    "An item that is matched cannot move to disposed",
    "The item changed after it was read",
  ])("says a refusal in words, not in codes: %s", async (sentence) => {
    api.mockRejectedValue(new OpsApiError(409, sentence));
    expect(await change({ change: "dispose", note: "Charity" })).toEqual({
      kind: "conflict",
      message: ITEM_CONFLICT,
    });
  });
});

describe("the forms", () => {
  const problem = (parsed: { error?: { issues: { message: string }[] } }) =>
    parsed.error?.issues[0]?.message;

  it("never takes a hand-over without the look at a photo ID", () => {
    const form = {
      change: "hand_over",
      handed_over_to: "Jane",
      matched_request_id: "",
      writer: OFFICER,
    };
    expect(problem(changeItemSchema.safeParse(form))).toBe(
      "Check the person's photo ID first"
    );
  });

  it("never takes a hand-over that does not say which match was shown", () => {
    const form = {
      change: "hand_over",
      handed_over_to: "Jane",
      identity_checked: "1",
      writer: OFFICER,
    };
    expect(problem(changeItemSchema.safeParse(form))).toBe(
      "Reload the page and try again."
    );
  });

  it("never takes a hand-over or a disposal that does not say who opened it", () => {
    const handOver = {
      change: "hand_over",
      handed_over_to: "Jane",
      identity_checked: "1",
      matched_request_id: "",
    };
    for (const form of [handOver, { change: "dispose", note: "Charity" }]) {
      expect(problem(changeItemSchema.safeParse(form))).toBe(
        "Reload the page and try again."
      );
    }
  });

  it.each([
    [120_000, true],
    [121_000, false],
    [-86_400_000, false],
  ])(
    "validates a found-item form opened %i ms from now",
    (offset, accepted) => {
      const now = Date.parse(OPENED);
      const clock = vi.spyOn(Date, "now").mockReturnValue(now);
      const parsed = newItemSchema.safeParse({
        category: "bag",
        description: "Blue backpack",
        found_on: "2026-12-22",
        place_found: "Gate 2",
        storage_place: "Shelf 4",
        request: ONCE,
        writer: OFFICER,
        opened_at: new Date(now + offset).toISOString(),
      });
      clock.mockRestore();
      expect(parsed.success).toBe(accepted);
    }
  );

  it.each(["2000-01-01T00:00:00.000Z", undefined])(
    "asks staff to check the list first when the opening time is %s",
    (opened_at) => {
      const parsed = newItemSchema.safeParse({
        category: "bag",
        description: "Blue backpack",
        found_on: "2026-12-22",
        place_found: "Gate 2",
        storage_place: "Shelf 4",
        request: ONCE,
        writer: OFFICER,
        opened_at,
      });
      expect(problem(parsed)).toContain("Check the found items list first");
    }
  );

  it("keeps the words on an expired plain post", async () => {
    const url = "https://ops.test/api/org/gaa/requests/found-items";
    const response = await POST(
      new Request(url, {
        body: new URLSearchParams({
          category: "bag",
          description: "Blue backpack with a red tag",
          found_on: "2026-12-22",
          place_found: "Gate 2",
          storage_place: "Shelf 4",
          opened_at: "2000-01-01T00:00:00.000Z",
          request: ONCE,
          writer: OFFICER,
        }),
        headers: { host: "ops.test", origin: "https://ops.test" },
        method: "POST",
      }),
      { params: Promise.resolve({ org: "gaa" }) }
    );
    expect(response.status).toBe(422);
    const html = await response.text();
    expect(html).toContain("Check the found items list first");
    expect(html).toContain("Blue backpack with a red tag");
    expect(html).toContain("Shelf 4");
    expect(api).not.toHaveBeenCalled();
  });

  it("asks for the kind of item instead of guessing one", () => {
    expect(
      problem(
        newItemSchema.safeParse({
          category: "",
          opened_at: OPENED,
          request: ONCE,
          writer: OFFICER,
        })
      )
    ).toBe("Choose what kind of item it is");
  });

  it("knows the page of each form", () => {
    expect(requestFormPage("gaa", "requests/found-items")).toBe(
      "/gaa/requests/found-items"
    );
    const page = `/gaa/requests/found-items/${ID}`;
    expect(requestFormPage("gaa", `requests/found-items/${ID}/change`)).toBe(
      page
    );
    expect(REQUEST_PAGE.test(page)).toBe(true);
    expect(REQUEST_PAGE.test("/gaa/requests/found-items")).toBe(true);
  });
});
