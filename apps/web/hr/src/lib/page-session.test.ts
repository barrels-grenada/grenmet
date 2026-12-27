import { beforeEach, describe, expect, it, vi } from "vitest";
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
vi.mock("@/lib/session", () => ({ requireSession: vi.fn(async () => BEN) }));

function from(account: string) {
  const data = new FormData();
  data.set("page_account", account);
  return data;
}

beforeEach(() => {
  request.headers = new Headers();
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

  it.each(["ana", ""])(
    "answers a plain post from %j with a page without forms",
    async (account) => {
      await expect(
        requirePageSession("/gaa/me/clock", from(account))
      ).rejects.toThrow("redirect /auth/not-done?back=%2Fgaa%2Fme%2Fclock");
    }
  );
});
