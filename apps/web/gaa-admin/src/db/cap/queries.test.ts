import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookie: vi.fn(),
  exchange: vi.fn(),
  request: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/server-session", () => ({
  readSessionCookie: mocks.cookie,
  exchangeSessionForAccessToken: mocks.exchange,
  authApiFetch: mocks.request,
}));

import { loadGmsCatalogue } from "./queries";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.cookie.mockResolvedValue("opaque");
  mocks.exchange.mockResolvedValue({ access_token: "scoped-token" });
});
it("exchanges the session and bypasses caching for the catalogue read", async () => {
  await loadGmsCatalogue();
  expect(mocks.exchange).toHaveBeenCalledWith("opaque");
  expect(mocks.request).toHaveBeenCalledWith(
    "/cap/gms-catalogue",
    expect.anything(),
    { accessToken: "scoped-token", cache: "no-store" }
  );
});
it("does not request the catalogue without a session", async () => {
  mocks.cookie.mockResolvedValue(null);
  await expect(loadGmsCatalogue()).rejects.toMatchObject({
    message: "Sign in to read the GMS catalogue.",
  });
  expect(mocks.request).not.toHaveBeenCalled();
});
