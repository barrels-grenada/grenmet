import { afterEach, describe, expect, it, vi } from "vitest";
import { publishReadSign } from "@/lib/hr-read-sign";
import { reportError } from "@/lib/report-error";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const ID = "33333333-3333-4333-8333-333333333333";

function answer(status: number, body: unknown) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json(body, { status }));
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
    expect(init?.headers).toEqual({ authorization: "Bearer tok-1" });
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
