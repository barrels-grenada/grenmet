import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockRedirect, mockCookiesSet, mockCookiesGet } = vi.hoisted(() => ({
  mockRedirect: vi.fn(),
  mockCookiesSet: vi.fn(),
  mockCookiesGet: vi.fn<(name: string) => { value: string } | undefined>(),
}));

vi.mock("next/navigation", () => ({ redirect: mockRedirect }));
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({
    set: mockCookiesSet,
    get: mockCookiesGet,
  }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));
vi.mock("posthog-node", () => ({
  PostHog: vi.fn().mockImplementation(() => ({
    capture: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  })),
}));

import { HttpResponse, http } from "msw";
import { forgotPasswordAction, resetPasswordAction } from "@/app/actions";
import { resetBadLink, resetSuccess } from "./handlers";
import { server } from "./msw-server";

const START = { error: null };
const RETURN_COOKIE = "auth_reset_return";
const SESSION_COOKIE = "auth_session";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function cookiesSetWith(name: string): unknown[][] {
  return mockCookiesSet.mock.calls.filter((call) => call[0] === name);
}

describe("resetPasswordAction (#3085)", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockCookiesSet.mockClear();
    mockCookiesGet.mockReset();
  });

  const reset = () =>
    resetPasswordAction(
      START,
      form({ token: "link", new_password: "a-fresh-unlisted-phrase-7" })
    );

  it.each([
    [undefined, null],
    ["/continue?app=gaa-admin", "/continue?app=gaa-admin"],
    ["https://evil.example.com/", null],
  ])(
    "saves the password, signs nobody in, and leads on from %s",
    async (kept, returnTo) => {
      server.use(resetSuccess);
      mockCookiesGet.mockImplementation((name) =>
        kept && name === RETURN_COOKIE ? { value: kept } : undefined
      );
      expect(await reset()).toEqual({
        done: { email: "jane@example.com", passwordReady: true, returnTo },
        error: null,
      });
      expect(cookiesSetWith(SESSION_COOKIE)).toHaveLength(0);
      expect(mockRedirect).not.toHaveBeenCalled();
      // The remembered address is used once.
      if (kept) expect(cookiesSetWith(RETURN_COOKIE).at(-1)?.[1]).toBe("");
    }
  );

  it("goes on when the API answers the message only", async () => {
    server.use(
      http.post("http://localhost:8000/api/v1/auth/password/reset", () =>
        HttpResponse.json({ message: "Password updated" })
      )
    );
    expect(await reset()).toEqual({
      done: { email: "", passwordReady: null, returnTo: null },
      error: null,
    });
  });

  it("shows the refusal of a spent link", async () => {
    server.use(resetBadLink);
    expect(await reset()).toEqual({
      error: "Link expired or already used. Request a new link.",
    });
  });

  it("needs only the one password field", async () => {
    const result = await resetPasswordAction(
      START,
      form({ token: "link", new_password: "" })
    );
    expect(result.error).toBe("New password is required.");
  });
});

describe("forgotPasswordAction remembers where the person was going (#3085)", () => {
  beforeEach(() => {
    mockCookiesSet.mockClear();
  });

  it("keeps a safe return address for the reset", async () => {
    server.use(
      http.post("http://localhost:8000/api/v1/auth/password/recovery", () =>
        HttpResponse.json({ message: "sent" })
      )
    );
    await forgotPasswordAction(
      { email: "", error: null, success: false },
      form({ email: "jane@example.com", returnTo: "/continue?app=gaa-admin" })
    );
    expect(cookiesSetWith(RETURN_COOKIE)[0]?.[1]).toBe(
      "/continue?app=gaa-admin"
    );
  });

  it("keeps nothing for an off-site address", async () => {
    server.use(
      http.post("http://localhost:8000/api/v1/auth/password/recovery", () =>
        HttpResponse.json({ message: "sent" })
      )
    );
    await forgotPasswordAction(
      { email: "", error: null, success: false },
      form({ email: "jane@example.com", returnTo: "https://evil.example.com" })
    );
    expect(cookiesSetWith(RETURN_COOKIE)).toHaveLength(0);
  });
});
