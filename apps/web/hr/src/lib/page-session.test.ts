import { beforeEach, describe, expect, it, vi } from "vitest";
import { NOT_CHECKED, NOT_SIGNED_IN } from "./page-account";
import { requirePageSession } from "./page-session";

const BEN = {
  accessToken: "tok-1",
  email: "ben@example.com",
  name: "Ben Example",
  userId: "ben",
};
const request = vi.hoisted(() => ({ headers: new Headers() }));

vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const signedIn = vi.hoisted(() => ({ away: false, now: true }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: () =>
    signedIn.away
      ? Promise.reject(new Error("no answer"))
      : Promise.resolve(signedIn.now ? BEN : null),
  requireSession: () => Promise.reject(new Error("redirect /signin")),
}));

function from(account: string) {
  const data = new FormData();
  data.set("page_account", account);
  return data;
}

beforeEach(() => {
  request.headers = new Headers();
  signedIn.away = false;
  signedIn.now = true;
});

describe("requirePageSession", () => {
  it("hands back the session to the person who opened the page", async () => {
    expect(await requirePageSession("/gaa", from("ben"))).toEqual({
      refusal: null,
      session: BEN,
    });
  });

  it("answers the page's own script with the reason", async () => {
    request.headers.set("next-action", "abc");
    const { refusal } = await requirePageSession("/gaa", from("ana"));
    expect(refusal).toContain("Ben Example is signed in now");
  });

  it("keeps the page when the server does not answer", async () => {
    signedIn.away = true;
    await expect(requirePageSession("/gaa", from("ben"))).rejects.toThrow(
      "no answer"
    );
    request.headers.set("next-action", "abc");
    expect(await requirePageSession("/gaa", from("ben"))).toEqual({
      refusal: NOT_CHECKED,
      session: null,
    });
  });

  it("answers the page's own script in place when it was locked or signed out", async () => {
    signedIn.now = false;
    await expect(requirePageSession("/gaa", from("ben"))).rejects.toThrow(
      "redirect /signin"
    );
    request.headers.set("next-action", "abc");
    expect(await requirePageSession("/gaa", from("ben"))).toEqual({
      refusal: NOT_SIGNED_IN,
      session: null,
    });
  });

  it.each(["ana", ""])(
    "answers a plain post from %j with a page without forms",
    async (account) => {
      await expect(
        requirePageSession("/gaa/me/clock", from(account))
      ).rejects.toThrow("redirect /auth/not-done?back=%2Fgaa%2Fme%2Fclock");
    }
  );
});
