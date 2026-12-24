import { switchedOn } from "@barrelsgd/auth/server";
import { describe, expect, it, vi } from "vitest";
import { lessonsOn } from "./lessons-switch";

vi.mock("@barrelsgd/auth/server", () => ({ switchedOn: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

describe("lessonsOn", () => {
  // The same key as TRAINING_COURSE in the API's releases.py.
  it.each([
    ["hr-training-course", true],
    ["another-switch", false],
  ])("with only %s on: %s", async (key, on) => {
    vi.mocked(switchedOn).mockImplementation(
      async (_config, keys) => new Set(keys.filter((item) => item === key))
    );
    expect(await lessonsOn()).toBe(on);
  });
});
