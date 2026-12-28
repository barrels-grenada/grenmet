import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import type { Write } from "@/test/plain-post";
import { ID, keeps, request, send, stubFastApi } from "@/test/plain-post";
import { POST as budgetStep } from "./[id]/[step]/route";
import { POST as budgetRegister } from "./register/[step]/route";

let writes: Write[];

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  writes = stubFastApi();
});

afterEach(() => vi.unstubAllGlobals());

describe("a budget request with scripts off", () => {
  it("gives back the reason that was typed when the step is not chosen", async () => {
    const response = await send(budgetStep, "budget", "return", {
      note: "One is enough",
    });
    expect(response.status).toBe(422);
    await keeps(response, `/gaa/budget/${ID}`, "One is enough");
    const unknown = await send(budgetStep, "budget", "pay", {});
    expect(unknown.status).toBe(404);
  });

  it("leads back to the form that has no request yet", async () => {
    const register = (step: string, body: Record<string, string>) =>
      budgetRegister(request(`budget/register/${step}`, body), {
        params: Promise.resolve({ org: "gaa", step }),
      });
    const asked = await register("ask", { item: "Printer", request: ID });
    expect(asked.status).toBe(422);
    await keeps(asked, "/gaa/budget/new", "Printer");
    const named = await register("deputy", {
      replaces: "",
      state_key: "",
      user_id: "",
    });
    expect(named.status).toBe(422);
    await keeps(named, "/gaa/budget/deputy", "Choose the deputy");
    expect((await register("pay", {})).status).toBe(404);
    expect(writes).toEqual([]);
  });
});
