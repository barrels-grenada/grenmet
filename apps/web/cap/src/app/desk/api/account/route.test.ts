import { expect, it, vi } from "vitest";
import { REFUSED_GATE, STAFF_ID, staffGate } from "@/test/desk-gate.fixture";
import { GET } from "./route";

const gate = vi.hoisted(() => ({ getDeskGate: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);

it.each([
  [staffGate(), STAFF_ID],
  [REFUSED_GATE, REFUSED_GATE.userId],
  [{ status: "signed-out" }, null],
])("names only the account that is signed in", async (now, id) => {
  gate.getDeskGate.mockResolvedValue(now);
  const response = await GET();
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ id });
});
