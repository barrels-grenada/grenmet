import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  readSessionCookie: vi.fn(),
  sessionAccountId: vi.fn(),
}));
vi.mock("@barrelsgd/auth/server", () => auth);
vi.mock("../../../lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

import SignIn from "./page";

const START = "/auth/start?returnTo=%2Fadmin";

async function markup(signIn?: string): Promise<string> {
  const element = await SignIn({
    searchParams: Promise.resolve(signIn ? { sign_in: signIn } : {}),
  });
  return renderToStaticMarkup(element);
}

beforeEach(() => {
  auth.readSessionCookie.mockReset().mockResolvedValue(null);
  auth.sessionAccountId.mockReset();
});

describe("CMS sign-in page", () => {
  it("sends a signed-out person straight on to the Barrels sign-in", async () => {
    await expect(markup()).rejects.toThrow(`redirect:${START}`);
  });

  it("does the same when the session has ended", async () => {
    auth.readSessionCookie.mockResolvedValue("old");
    auth.sessionAccountId.mockResolvedValue(null);
    await expect(markup()).rejects.toThrow(`redirect:${START}`);
  });

  it("stops for a signed-in account without access, and lets it sign out", async () => {
    auth.readSessionCookie.mockResolvedValue("live");
    auth.sessionAccountId.mockResolvedValue("ann");
    const html = await markup();
    expect(html).toContain("could not open the editor for this account");
    expect(html).toContain('action="/auth/logout"');
    expect(html).toContain('value="ann"');
    expect(html).not.toContain(START);
  });

  it("stops in an outage, so that nobody goes round in circles", async () => {
    auth.readSessionCookie.mockResolvedValue("live");
    auth.sessionAccountId.mockRejectedValue(new Error("down"));
    expect(await markup()).toContain("could not open the editor");
  });

  it("explains an expired sign-in link and offers to try again", async () => {
    const html = await markup("expired");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Sign-in did not finish");
    expect(html).toContain(`href="${START}"`);
  });
});
