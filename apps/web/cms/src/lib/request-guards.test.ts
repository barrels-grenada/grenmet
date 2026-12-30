import { describe, expect, it, vi } from "vitest";

vi.mock("@barrelsgd/auth/server", () => ({ getRequestOrigin: vi.fn() }));

import { isFromAnotherSite } from "./request-guards";

const CMS = "https://cms.barrels.test";
const EVIL = "https://evil.test";
const CROSS = { "sec-fetch-site": "cross-site" };
const PAGE = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };

describe("isFromAnotherSite", () => {
  it.each([
    ["a page of the editor", { "sec-fetch-site": "same-origin" }],
    ["a save from the editor", { origin: CMS }],
    ["the way back from Google's sign-in, or a link", { ...CROSS, ...PAGE }],
  ])("lets %s through", (_case, headers) => {
    expect(isFromAnotherSite(new Headers(headers), CMS)).toBe(false);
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
    expect(isFromAnotherSite(new Headers(headers), CMS)).toBe(true);
  });
});
