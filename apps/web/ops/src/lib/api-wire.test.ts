import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "https://api.test",
    authApiPrefix: "/api/v1",
  }),
}));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import * as api from "@/lib/api";

const fetchMock = vi.fn();
const T = "tok";
const O = "org_1";

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(() =>
    Promise.resolve(Response.json({ detail: "No." }, { status: 409 }))
  );
  vi.stubGlobal("fetch", fetchMock);
});

/** What went over the network, whichever way `fetch` was called. */
async function sent() {
  const [input, init] = fetchMock.mock.calls[0] ?? [];
  const request = new Request(input, init);
  const url = new URL(request.url);
  return {
    method: request.method,
    path: url.pathname.replace("/api/v1", ""),
    query: [...url.searchParams],
    body: await request.text(),
    headers: request.headers,
  };
}

type Wire = [
  name: string,
  call: () => Promise<unknown>,
  method: string,
  path: string,
  query?: [string, string][],
  body?: unknown,
];

const range = {
  from: "2026-12-21T00:00:00-04:00",
  to: "2026-12-22T00:00:00+00:00",
  q: "fuel & oil",
};
const shift = { period_from: range.from, period_to: range.to, note: "n" };

const WIRE: Wire[] = [
  ["picture", () => api.getPicture(T, O), "GET", "/opspicture/org/picture"],
  ["logs", () => api.listLogs(T, O), "GET", "/opslog/org/logs"],
  [
    "logs with archived",
    () => api.listLogs(T, O, true),
    "GET",
    "/opslog/org/logs",
    [["include_archived", "true"]],
  ],
  [
    "new entry",
    () => api.createLogEntry(T, O, "olg_1", { text: "t" }),
    "POST",
    "/opslog/org/logs/olg_1/entries",
    [],
    { text: "t" },
  ],
  [
    "categories",
    () => api.listIncidentCategories(T, O),
    "GET",
    "/incidents/org/categories",
  ],
  [
    "new incident",
    () => api.createIncident(T, O, { title: "t" }),
    "POST",
    "/incidents/org/incidents",
    [],
    { title: "t" },
  ],
  [
    "open",
    () => api.openIncident(T, O, "inc_1"),
    "POST",
    "/incidents/org/incidents/inc_1/open",
  ],
  [
    "incidents",
    () => api.listIncidents(T, O),
    "GET",
    "/incidents/org/incidents",
    [["size", "50"]],
  ],
  [
    "older open incidents",
    () => api.listIncidents(T, O, "open", 2),
    "GET",
    "/incidents/org/incidents",
    [
      ["page", "2"],
      ["size", "50"],
      ["status", "open"],
    ],
  ],
  [
    "open incidents at the report airport or with no airport recorded",
    () => api.listIncidents(T, O, "open", 2, "TGPY"),
    "GET",
    "/incidents/org/incidents",
    [
      ["airport_or_unspecified", "TGPY"],
      ["page", "2"],
      ["size", "50"],
      ["status", "open"],
    ],
  ],
  [
    "incidents by status",
    () => api.listIncidents(T, O, "open"),
    "GET",
    "/incidents/org/incidents",
    [
      ["size", "50"],
      ["status", "open"],
    ],
  ],
  [
    "incident",
    () => api.getIncident(T, O, "inc_1"),
    "GET",
    "/incidents/org/incidents/inc_1",
  ],
  [
    "action",
    () => api.createTimelineEntry(T, O, "inc_1", { text: "t" }),
    "POST",
    "/incidents/org/incidents/inc_1/timeline",
    [],
    { text: "t" },
  ],
  [
    "close",
    () => api.closeIncident(T, O, "inc_1"),
    "POST",
    "/incidents/org/incidents/inc_1/close",
  ],
  [
    "entries, no filter",
    () => api.listLogEntries(T, O, "olg_1", { q: "" }),
    "GET",
    "/opslog/org/logs/olg_1/entries",
    [["limit", "100"]],
  ],
  [
    "entries, filtered",
    () => api.listLogEntries(T, O, "olg_1", range),
    "GET",
    "/opslog/org/logs/olg_1/entries",
    [
      ["limit", "100"],
      ["occurred_from", range.from],
      ["occurred_to", range.to],
      ["q", range.q],
    ],
  ],
  [
    "entry",
    () => api.getLogEntry(T, O, "ole_1"),
    "GET",
    "/opslog/org/entries/ole_1",
  ],
  [
    "comment",
    () => api.createLogComment(T, O, "ole_1", { text: "t" }),
    "POST",
    "/opslog/org/entries/ole_1/comments",
    [],
    { text: "t" },
  ],
  [
    "follow up",
    () => api.setLogEntryFollowUp(T, O, "ole_1", false),
    "PUT",
    "/opslog/org/entries/ole_1/follow-up",
    [],
    { open: false },
  ],
  [
    "handovers",
    () => api.listHandovers(T, O, "olg_1"),
    "GET",
    "/opslog/org/logs/olg_1/handovers",
    [["skip", "0"]],
  ],
  [
    "hand over",
    () => api.createHandover(T, O, "olg_1", shift),
    "POST",
    "/opslog/org/logs/olg_1/handovers",
    [],
    shift,
  ],
  [
    "handover",
    () => api.getHandover(T, O, "olh_1"),
    "GET",
    "/opslog/org/handovers/olh_1",
  ],
  [
    "take over",
    () => api.acknowledgeHandover(T, O, "olh_1"),
    "POST",
    "/opslog/org/handovers/olh_1/acknowledge",
  ],
  [
    "take back",
    () => api.takeBackHandover(T, O, "olh_1"),
    "POST",
    "/opslog/org/handovers/olh_1/take-back",
  ],
];

describe("what each call sends", () => {
  it.each(WIRE)("%s", async (_name, call, method, path, query, body) => {
    await expect(call()).rejects.toMatchObject({
      name: "OpsApiError",
      status: 409,
      detail: "No.",
    });
    const request = await sent();
    expect(request).toMatchObject({ method, path, query: query ?? [] });
    expect(request.body).toBe(body ? JSON.stringify(body) : "");
    expect(request.headers.get("authorization")).toBe("Bearer tok");
    expect(request.headers.get("x-barrels-organisation")).toBe(O);
  });

  it("asks for the memberships without an organisation", async () => {
    await expect(api.listMyMemberships(T)).rejects.toMatchObject({
      status: 409,
    });
    const request = await sent();
    expect(request.path).toBe("/organisations/mine");
    expect(request.headers.has("x-barrels-organisation")).toBe(false);
  });
});

describe("the answers", () => {
  it("cuts a long refusal to 300 characters and ignores one that is no sentence", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ detail: "a".repeat(400) }, { status: 409 })
    );
    await expect(api.getPicture(T, O)).rejects.toMatchObject({
      detail: "a".repeat(300),
    });
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    await expect(api.getPicture(T, O)).rejects.toMatchObject({
      status: 502,
      detail: undefined,
    });
  });

  it("refuses an answer of the wrong shape", async () => {
    fetchMock.mockResolvedValue(Response.json({ nope: true }));
    await expect(api.getPicture(T, O)).rejects.toMatchObject({
      name: "ZodError",
    });
  });

  it("hands back the handover PDF unread", async () => {
    fetchMock.mockResolvedValue(
      new Response("%PDF", {
        headers: {
          "content-type": "application/pdf",
          "content-disposition": "attachment; filename=h.pdf",
        },
      })
    );
    const response = await api.getHandoverPdf(T, O, "olh_1");
    expect(response.bodyUsed).toBe(false);
    expect(response.headers.get("content-disposition")).toBe(
      "attachment; filename=h.pdf"
    );
    expect(await response.text()).toBe("%PDF");
    expect((await sent()).path).toBe("/opslog/org/handovers/olh_1/pdf");
  });
});
