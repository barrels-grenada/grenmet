import { describe, expect, it, vi } from "vitest";
import { readFastApiIdentity } from "./fastapi-identity";
import { fastApiStrategy } from "./fastapi-strategy";

vi.mock("../env", () => ({
  getEnv: () => ({ CMS_URL: "https://cms.barrels.test" }),
}));
vi.mock("./fastapi-identity", () => ({
  readFastApiIdentity: vi.fn(async () => null),
}));
vi.mock("./deleted-accounts", () => ({ lookForDeletedAccounts: vi.fn() }));

import { isFromAnotherSite } from "./another-site";

const CMS = "https://cms.barrels.test";
const EVIL = "https://evil.test";
const CROSS = { "sec-fetch-site": "cross-site" };
const PAGE = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };

describe("isFromAnotherSite", () => {
  it("uses the API request path even with an editor header, and keeps page sign-in", async () => {
    const headers = new Headers({
      ...CROSS,
      ...PAGE,
      "x-cms-page": "/admin?page=2",
    });
    const authenticate = (req?: object) =>
      fastApiStrategy.authenticate({
        headers,
        req,
        payload: {},
      } as Parameters<typeof fastApiStrategy.authenticate>[0]);
    await authenticate({ payloadAPI: "REST", pathname: "/api/users" });
    expect(readFastApiIdentity).not.toHaveBeenCalled();
    await authenticate({ payloadAPI: "local", pathname: "/" });
    await authenticate();
    expect(readFastApiIdentity).toHaveBeenCalledTimes(2);
  });

  it.each(["/api", "/api/users/me"])(
    "refuses cross-site navigation to %s",
    (pathname) => {
      expect(
        isFromAnotherSite(new Headers({ ...CROSS, ...PAGE }), CMS, pathname)
      ).toBe(true);
    }
  );

  it.each([
    ["a page of the editor", { "sec-fetch-site": "same-origin" }],
    ["a save from the editor", { origin: CMS }],
    ["the way back from Google's sign-in, or a link", { ...CROSS, ...PAGE }],
  ])("lets %s through", (_case, headers) => {
    expect(
      isFromAnotherSite(new Headers(headers), CMS, "/admin/collections/stories")
    ).toBe(false);
  });

  it.each([
    ["a form of another site", { ...CROSS, ...PAGE, origin: EVIL }],
    ["a form that hides its site", { ...CROSS, ...PAGE, origin: "null" }],
    ["a script of another site", { ...CROSS, "sec-fetch-mode": "cors" }],
    [
      "a frame in another site",
      { ...CROSS, ...PAGE, "sec-fetch-dest": "iframe" },
    ],
  ])("refuses %s", (_case, headers) => {
    expect(
      isFromAnotherSite(new Headers(headers), CMS, "/admin/collections/stories")
    ).toBe(true);
  });
});
