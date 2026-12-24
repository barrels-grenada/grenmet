import { afterEach, beforeEach, describe, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import { ID, keeps, send, stubFastApi } from "@/test/plain-post";
import { POST as keyStep } from "./[id]/[step]/route";

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  stubFastApi();
});

afterEach(() => vi.unstubAllGlobals());

describe("a step on a key with scripts off", () => {
  it("gives back what was typed about a lost key", async () => {
    const response = await send(keyStep, "keys", "lost", {
      note: "Left on the bus",
    });
    await keeps(response, `/gaa/keys/${ID}`, "Left on the bus");
  });
});
