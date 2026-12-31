import { afterEach, describe, expect, it, vi } from "vitest";
import {
  loadReadSignConfirmations,
  loadReadSignReaders,
  publishReadSign,
} from "@/lib/hr-read-sign";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ID = "33333333-3333-4333-8333-333333333333";

function answer(status: number, body: unknown) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json(body, { status }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(reportError).mockClear();
});

describe("publishReadSign", () => {
  it("posts the form with the person's token, to the versions of a document", async () => {
    const spy = answer(403, { detail: "You cannot ask this department" });
    const body = new FormData();
    const outcome = await publishReadSign("tok-1", body, ID);
    expect(outcome).toEqual({
      ok: false,
      reason: "refused",
      message: "You cannot ask this department",
    });
    const [url, init] = spy.mock.calls[0] ?? [];
    expect(String(url)).toContain(`/hr/read-sign-documents/${ID}/versions`);
    expect(init?.body).toBe(body);
    const sent = new Headers(init?.headers);
    expect(sent.get("authorization")).toBe("Bearer tok-1");
    // `fetch` writes it with the boundary; one set here would break the upload.
    expect(sent.has("content-type")).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server error and never shows its text", async () => {
    answer(503, { detail: "Document storage is not configured" });
    expect(await publishReadSign("tok-1", new FormData())).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledOnce();
  });
});

describe("reading who confirmed", () => {
  it("asks for the page and the choice made, and for a version only when named", async () => {
    const spy = answer(404, { detail: "Not found" });
    expect(
      await loadReadSignReaders("tok-1", ID, { page: 2, waiting: true })
    ).toEqual({ ok: false, reason: "not-granted" });
    await loadReadSignConfirmations("tok-1", ID);
    await loadReadSignConfirmations("tok-1", ID, { version: 3 });
    const asked = spy.mock.calls.map(([url]) => new URL(String(url)));
    expect(asked[0]?.pathname).toBe(
      `/api/v1/hr/read-sign-documents/${ID}/readers`
    );
    expect(Object.fromEntries(asked[0]?.searchParams ?? [])).toEqual({
      page: "2",
      size: "20",
      waiting_only: "true",
    });
    expect(asked[1]?.searchParams.has("version_number")).toBe(false);
    expect(asked[2]?.searchParams.get("version_number")).toBe("3");
    expect(reportError).not.toHaveBeenCalled();
  });
});
