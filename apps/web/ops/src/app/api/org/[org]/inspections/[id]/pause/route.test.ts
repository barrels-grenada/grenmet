import { beforeEach, describe, expect, it, vi } from "vitest";

const setPaused = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/session", () => ({
  getSession: () => Promise.resolve({ accessToken: "tok", userId: "u-me" }),
}));
vi.mock("@/lib/inspections/data", () => ({ setPaused }));

import { POST as resume } from "../resume/route";
import { POST as pause } from "./route";

const SITE = "https://ops.test";
const ID = "ins_0123456789abcdef";

beforeEach(() => {
  setPaused.mockReset();
  setPaused.mockResolvedValue({ kind: "ok", message: "" });
});

describe("pausing and going on", () => {
  it.each([
    ["pause", pause, true],
    ["resume", resume, false],
  ] as const)("%s asks for its own state", async (step, post, paused) => {
    const response = await post(
      new Request(`${SITE}/api/org/gaa/inspections/${ID}/${step}`, {
        body: JSON.stringify({ writer: "u-me" }),
        headers: {
          "content-type": "application/json",
          host: "ops.test",
          origin: SITE,
          "x-forwarded-proto": "https",
        },
        method: "POST",
      }),
      { params: Promise.resolve({ id: ID, org: "gaa" }) }
    );
    expect(response.status).toBe(201);
    expect(setPaused).toHaveBeenCalledWith("tok", "gaa", ID, paused);
  });
});
