import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

import type { Write } from "@/test/plain-post";
import { ID, keeps, send, stubFastApi } from "@/test/plain-post";
import { POST as vehicleStep } from "./[id]/[step]/route";

const BLOCK = "00000000-0000-4000-8000-0000000000bb";

let writes: Write[];

beforeEach(() => {
  getSession.mockResolvedValue({ accessToken: "tok", userId: "u-me" });
  writes = stubFastApi();
});

afterEach(() => vi.unstubAllGlobals());

describe("a step on a vehicle with scripts off", () => {
  it("gives back the answers of a vehicle check", async () => {
    const response = await send(vehicleStep, "vehicles", "check", {
      "answer.brakes": "fault",
      "answer.lights": "",
      "label.lights": "Lights and horn",
      list_version: "1",
      "remark.brakes": "Pulls to the left",
      "remark.lights": "",
      release_id: BLOCK,
      request: ID,
    });
    expect(response.status).toBe(422);
    expect(writes).toEqual([]);
    await keeps(
      response,
      `/gaa/vehicles/${ID}/check`,
      "Not answered yet: Lights and horn.",
      "Answer: brakes",
      "Pulls to the left"
    );
  });

  it("takes a reason of full length with line breaks", async () => {
    const reason = `${"a".repeat(999)}\r\n${"b".repeat(1000)}`;
    await send(vehicleStep, "vehicles", "retire", { reason });
    expect(writes).toMatchObject([
      { body: { reason: reason.replace("\r\n", "\n") } },
    ]);
  });
});
