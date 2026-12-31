import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadPublicWarnings } from "@/lib/load-public-warnings";

const UNAVAILABLE = { status: "unavailable" };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

const answer = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));
const empty = () => ({
  as_of: new Date().toISOString(),
  groups: [],
  activeCount: 0,
  later: [],
});

describe("loadPublicWarnings", () => {
  it("reads the public list without the person's token and without a cache", async () => {
    answer(empty());
    expect(await loadPublicWarnings()).toMatchObject({
      inEffect: [],
      status: "ok",
    });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("http://localhost:8000/api/cap/warnings");
    expect(init).toEqual({
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
  });

  it("is not an empty list when the API refuses", async () => {
    answer({ detail: "Warnings are temporarily unavailable" }, 503);
    expect(await loadPublicWarnings()).toEqual(UNAVAILABLE);
  });

  it("is not an empty list when the API cannot be reached", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(await loadPublicWarnings()).toEqual(UNAVAILABLE);
  });

  it("is not an empty list when the answer has another shape", async () => {
    answer({ as_of: new Date().toISOString() });
    expect(await loadPublicWarnings()).toEqual(UNAVAILABLE);
  });
});
