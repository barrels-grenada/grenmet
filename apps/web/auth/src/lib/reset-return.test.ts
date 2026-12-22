import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const jar = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: () => Promise.resolve(jar) }));
vi.mock("./env", () => ({ env: { NODE_ENV: "production" } }));
vi.mock("./return-to", () => ({
  getSafeReturnTo: (value: string | null | undefined) =>
    value === "/continue?app=docs" ? value : null,
}));

import { rememberResetReturn, takeResetReturn } from "./reset-return";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  jar.get.mockReset();
  jar.set.mockReset();
});

describe("reset-return cookie (#3133)", () => {
  it("is set as a __Host- cookie: Secure, Path=/, no Domain", async () => {
    await rememberResetReturn("/continue?app=docs");
    const [name, value, options] = jar.set.mock.calls[0] ?? [];
    expect(name).toBe("__Host-auth_reset_return");
    expect(value).toBe("/continue?app=docs");
    expect(options).toMatchObject({ httpOnly: true, path: "/", secure: true });
    expect(options).not.toHaveProperty("domain");
  });

  it("is read from the prefixed name and cleared with the same attributes", async () => {
    jar.get.mockImplementation((name: string) =>
      name === "__Host-auth_reset_return"
        ? { value: "/continue?app=docs" }
        : undefined
    );
    expect(await takeResetReturn()).toBe("/continue?app=docs");
    const cleared = jar.set.mock.calls.find(
      (call) => call[0] === "__Host-auth_reset_return"
    );
    expect(cleared?.[1]).toBe("");
    expect(cleared?.[2]).toMatchObject({ maxAge: 0, path: "/", secure: true });
  });

  it("still honours a bare cookie from before the rename, and clears it", async () => {
    jar.get.mockImplementation((name: string) =>
      name === "auth_reset_return" ? { value: "/continue?app=docs" } : undefined
    );
    expect(await takeResetReturn()).toBe("/continue?app=docs");
    expect(jar.set.mock.calls.map((call) => call[0])).toContain(
      "auth_reset_return"
    );
  });

  it("never follows an off-site address, whichever name carries it", async () => {
    jar.get.mockReturnValue({ value: "https://evil.example.com/" });
    expect(await takeResetReturn()).toBeNull();
  });
});
