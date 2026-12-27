import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const change = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/inspections/setup", () => ({
  CHECKLIST_CHANGES: { move: () => change },
}));

import { POST } from "./route";

const SITE = "https://ops.test";
const ID = "itp_0123456789abcdef";
const PAGE = `/gaa/inspections/checklists/${ID}`;

function send(step: string) {
  const address = `${SITE}/api/org/gaa/inspections/checklists/${ID}/${step}`;
  return POST(
    new Request(address, {
      body: JSON.stringify({
        key: "a",
        past: "b",
        request: "00000000-0000-4000-8000-0000000000aa",
        to: "up",
        what: "point",
        writer: "u-me",
      }),
      headers: {
        "content-type": "application/json",
        host: "ops.test",
        origin: SITE,
        "x-forwarded-proto": "https",
      },
      method: "POST",
    }),
    { params: Promise.resolve({ id: ID, org: "gaa", step }) }
  );
}

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  change.mockResolvedValue({
    kind: "ok",
    message: "",
    to: `${PAGE}#point-a`,
  });
});

describe("one change to a checklist", () => {
  it("goes back to its point, with the notice on the page", async () => {
    const response = await send("move");
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      to: `${PAGE}#point-a`,
    });
    // A path with "#" in it would match no page.
    expect(response.cookies.get("ops_flash")?.path).toBe(PAGE);
    expect(change).toHaveBeenCalledWith("tok", "gaa", ID);
  });

  it("knows only its own steps", async () => {
    expect((await send("constructor")).status).toBe(404);
  });
});
