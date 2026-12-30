// @vitest-environment jsdom
import {
  readHeaderPerson,
  signOutPage,
  wasSignedIn,
} from "@barrelsgd/ui/lib/header-person";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const AUTH = "https://auth.test";
const answer = (body: unknown, status = 200) => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(body, { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe("readHeaderPerson", () => {
  it("asks the sign-in site with its own cookie, and keeps no name", async () => {
    const fetchMock = answer({
      person: { initials: "KB", name: "Keisha", photo: true },
    });
    expect(await readHeaderPerson(AUTH)).toEqual({
      initials: "KB",
      name: "Keisha",
      photoUrl: "https://auth.test/who/photo",
    });
    expect(fetchMock.mock.calls[0]).toMatchObject([
      "https://auth.test/who",
      { credentials: "include" },
    ]);
    expect(wasSignedIn()).toBe(true);
    expect(JSON.stringify({ ...localStorage })).not.toContain("Keisha");
  });

  it("forgets the visitor once nobody is signed in", async () => {
    localStorage.setItem("barrels-signed-in", "1");
    answer({ person: null });
    expect(await readHeaderPerson(AUTH)).toBeNull();
    expect(wasSignedIn()).toBe(false);
  });

  it.each([
    [{ person: null }, 403],
    [{ person: null }, 503],
    ["odd", 200],
    [{ person: { name: 1 } }, 200],
  ])("reads %j with %i as nobody", async (body, status) => {
    answer(body, status);
    expect(await readHeaderPerson(AUTH)).toBeNull();
  });

  it("reads a failed request as nobody", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    expect(await readHeaderPerson(AUTH)).toBeNull();
  });
});

it("carries the page to come back to when the visitor stays", () => {
  const page = new URL(
    signOutPage(AUTH, "https://barrels.gd/contact/?a=1&b=2")
  );
  expect(page.pathname).toBe("/sign-out");
  expect(page.searchParams.get("returnTo")).toBe(
    "https://barrels.gd/contact/?a=1&b=2"
  );
});
