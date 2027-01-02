import { getPayload } from "payload";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("payload", async (original) => ({
  ...(await original<typeof import("payload")>()),
  getPayload: vi.fn(),
}));
vi.mock("../../../../payload.config", () => ({ default: {} }));
vi.mock("../../../../lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("../../../../env", () => ({
  getEnv: () => ({ AUTH_API_URL: "http://localhost:8186" }),
}));

const ask = (page = "1") =>
  GET(new Request(`http://localhost/api/public/gaa-news?page=${page}`));
const flag = (value?: boolean) => {
  const fetch = vi.fn((req: Request) => {
    expect(new URL(req.url).searchParams.get("keys")).toBe("cms-gaa-news");
    expect(req.cache).toBe("no-store");
    return Promise.resolve(Response.json({ flags: { "cms-gaa-news": value } }));
  });
  vi.stubGlobal("fetch", fetch);
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe("GAA build feed", () => {
  it("answers 404 before validating input or opening the database while off or unavailable", async () => {
    for (const value of [false, undefined]) {
      flag(value);
      expect((await ask("bad")).status).toBe(404);
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect((await ask()).status).toBe(404);
    expect(getPayload).not.toHaveBeenCalled();
  });
  it("applies Signal's page size and limits and never caches a response", async () => {
    flag(true);
    for (const page of ["", "0", "1.2", "100000"])
      expect((await ask(page)).status).toBe(400);
    const find = vi.fn().mockResolvedValue({ docs: [], nextPage: 3 });
    vi.mocked(getPayload).mockResolvedValue({ find } as never);
    const response = await ask("2");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ items: [], nextPage: 3 });
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "gaa-news",
        overrideAccess: false,
        limit: 100,
        page: 2,
        sort: ["-articleDate", "id"],
      })
    );
    find.mockRejectedValue(new Error("down"));
    expect((await ask()).status).toBe(503);
  });
});
