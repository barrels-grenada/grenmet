import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
const set = vi.fn((name: string, value: string) => {
  jar.set(name, value);
});
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { value: jar.get(name) } : undefined,
    set,
  }),
}));

function load(nodeEnv: string) {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.doMock("./env", () => ({ env: { NODE_ENV: nodeEnv } }));
  return import("./code-link-cookies");
}

beforeEach(() => {
  jar.clear();
  set.mockClear();
});

describe("the code browser cookies", () => {
  it("use the __Host- prefix in production", async () => {
    const lib = await load("production");
    await lib.startCodeBrowser("/back");
    expect([...jar.keys()].sort()).toEqual([
      "__Host-code_browser",
      "__Host-code_return_to",
    ]);
    expect((await lib.readCodeBrowser()).returnTo).toBe("/back");
    await lib.clearCodeBrowser();
    expect(jar.get("__Host-code_browser")).toBe("");
  });

  it("keep the bare names in development (plain http)", async () => {
    const lib = await load("development");
    const nonce = await lib.startCodeBrowser(null);
    expect(jar.get("code_browser")).toBe(nonce);
    expect([...jar.keys()].some((key) => key.startsWith("__Host-"))).toBe(
      false
    );
  });
});
