import { describe, expect, it, vi } from "vitest";

vi.mock("payload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("payload")>()),
  getPayload: vi.fn(),
}));
vi.mock("../../../../payload.config", () => ({ default: {} }));
vi.mock("../../../../lib/report-error", () => ({ reportError: vi.fn() }));

import { getPayload } from "payload";
import { GET } from "./route";

const ask = (query: string) =>
  GET(new Request(`http://localhost/api/public/signal${query}`));

describe("public Signal feed", () => {
  it("reads published items only, with the access rules on", async () => {
    const find = vi.fn().mockResolvedValue({ docs: [], nextPage: 3 });
    vi.mocked(getPayload).mockResolvedValue({ find } as never);
    const response = await ask("?kind=stories&page=2");
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ items: [], nextPage: 3 });
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "signal-stories",
        overrideAccess: false,
        page: 2,
        sort: ["-publishedAt", "id"],
        where: {
          and: expect.arrayContaining([{ status: { equals: "published" } }]),
        },
      })
    );
  });

  it("rejects an unknown kind or page", async () => {
    for (const query of [
      "",
      "?kind=toString",
      "?kind=media",
      "?kind=stories&page=0",
      "?kind=briefs&page=two",
    ])
      expect([query, (await ask(query)).status]).toEqual([query, 400]);
  });

  it("answers 503 when the content cannot be read", async () => {
    vi.mocked(getPayload).mockRejectedValue(new Error("down"));
    expect((await ask("?kind=briefs")).status).toBe(503);
  });
});
