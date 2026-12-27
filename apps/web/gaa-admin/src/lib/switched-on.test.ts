import { beforeEach, describe, expect, it, vi } from "vitest";

const { readSwitches } = vi.hoisted(() => ({ readSwitches: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({ switchedOn: readSwitches }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
// Outside a server render React's `cache` remembers nothing. This one keeps its
// rule: the same argument, compared by identity, gets the same answer.
vi.mock("react", () => ({
  cache: <T>(read: (key: string) => T) => {
    const answers = new Map<string, T>();
    return (key: string) => {
      if (!answers.has(key)) answers.set(key, read(key));
      return answers.get(key);
    };
  },
}));

describe("switchedOn", () => {
  beforeEach(() => {
    vi.resetModules();
    readSwitches.mockReset();
    readSwitches.mockImplementation((_config, keys: string[]) =>
      Promise.resolve(new Set(keys))
    );
  });

  it("asks once for the same keys, in any order and with doubles", async () => {
    const { switchedOn } = await import("./switched-on");
    await switchedOn(["b", "a"]);
    const again = await switchedOn(["a", "b", "a"]);
    expect(again).toEqual(new Set(["a", "b"]));
    expect(readSwitches).toHaveBeenCalledTimes(1);
    expect(readSwitches.mock.calls[0]?.[1]).toEqual(["a", "b"]);
  });

  it("asks again for other keys", async () => {
    const { switchedOn } = await import("./switched-on");
    await switchedOn(["a", "b"]);
    await switchedOn(["a"]);
    expect(readSwitches).toHaveBeenCalledTimes(2);
  });

  it("passes no keys on as an empty list, not as one empty key", async () => {
    const { switchedOn } = await import("./switched-on");
    await switchedOn([]);
    expect(readSwitches.mock.calls[0]?.[1]).toEqual([]);
  });
});
