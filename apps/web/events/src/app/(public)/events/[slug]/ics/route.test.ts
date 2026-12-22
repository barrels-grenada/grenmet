import type * as AuthServer from "@barrelsgd/auth/server";
import { describe, expect, it, vi } from "vitest";

const buildIcs = vi.hoisted(() => vi.fn(() => "BEGIN:VCALENDAR"));
vi.mock("server-only", () => ({}));
vi.mock("@/data/events-api", () => ({
  getEventBySlug: () => Promise.resolve({ slug: "regatta" }),
}));
vi.mock("@/lib/ics", () => ({ buildIcs }));
vi.mock("@barrelsgd/auth/server", async (importOriginal) => ({
  getRequestOrigin: (await importOriginal<typeof AuthServer>())
    .getRequestOrigin,
}));

import { GET } from "./route";

describe("GET /events/[slug]/ics", () => {
  it("links to the public host, not the server's bind address", async () => {
    const response = await GET(
      new Request("https://0.0.0.0:3009/events/regatta/ics", {
        headers: { host: "events.barrels.test" },
      }),
      { params: Promise.resolve({ slug: "regatta" }) }
    );
    expect(buildIcs).toHaveBeenCalledWith(
      expect.anything(),
      "https://events.barrels.test/events/regatta",
      expect.any(Date)
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
});
