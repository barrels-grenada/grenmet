import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET as followUp } from "@/app/[orgSlug]/read-and-sign/[documentId]/download/route";
import { getSession } from "@/lib/session";
import { POST as open, GET as saved } from "./route";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(async () => ({
    ok: true,
    organisations: [{ id: "org-1", name: "GAA", scope: "SELF", slug: "gaa" }],
  })),
}));

const ID = "44444444-4444-4444-8444-444444444444";
const API = "http://localhost:8000/api/v1/hr";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const ME = "22222222-2222-4222-8222-222222222222";
const HOST = "http://localhost:3016";
const request = new NextRequest(`${HOST}/x`);

/** The form of the page, posted for `account`. */
function press(account?: string, origin = HOST) {
  const body = new URLSearchParams(account ? { page_account: account } : {});
  return new NextRequest(`${HOST}/x`, {
    body,
    headers: { host: "localhost:3016", origin },
    method: "POST",
  });
}

const mine = { params: Promise.resolve({ orgSlug: "gaa", versionId: ID }) };

function answer(status: number) {
  const asked = vi.fn();
  const reply = () => {
    asked();
    return status === 307
      ? HttpResponse.redirect("https://files.example.test/signed", 307)
      : HttpResponse.json({ detail: "No" }, { status });
  };
  server.use(
    http.get(`${API}/me/read-sign/${ID}/download`, reply),
    http.get(`${API}/read-sign-documents/${ID}/download`, reply)
  );
  return asked;
}

describe("opening a document to read and sign", () => {
  it("goes to the short-lived link", async () => {
    answer(307);
    const response = await open(press(ME), mine);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://files.example.test/signed"
    );
  });

  it.each([
    ["another person", "44444444-0000-4000-8000-000000000000"],
    ["nobody", undefined],
  ])("asks for no file when the page names %s", async (_who, account) => {
    const asked = answer(307);
    const response = await open(press(account), mine);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/gaa/me/read-and-sign?download=account"
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("opens nothing from another site", async () => {
    const asked = answer(307);
    const response = await open(press(ME, "https://other.example"), mine);
    expect(response.status).toBe(403);
    expect(asked).not.toHaveBeenCalled();
  });

  it("leads from a saved address to the page, without opening anything", async () => {
    const asked = answer(307);
    const response = await saved(request, mine);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/gaa/me/read-and-sign?download=again"
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("goes back to the page when nobody is signed in any more", async () => {
    vi.mocked(getSession).mockResolvedValueOnce(null);
    const asked = answer(307);
    const response = await open(press(ME), mine);
    expect(response.status).toBe(303);
    expect(asked).not.toHaveBeenCalled();
  });

  it.each([
    [404, "missing"],
    [403, "missing"],
    [409, "replaced"],
    [503, "unavailable"],
  ])("goes back to the page with a reason on %i", async (status, reason) => {
    answer(status);
    const own = await open(press(ME), mine);
    const other = await followUp(request, {
      params: Promise.resolve({ documentId: ID, orgSlug: "gaa" }),
    });
    expect([own.status, other.status]).toEqual([303, 303]);
    expect(own.headers.get("location")).toBe(
      `/gaa/me/read-and-sign?download=${reason}`
    );
    expect(other.headers.get("location")).toBe(
      `/gaa/read-and-sign/${ID}?download=${reason}`
    );
  });
});
