import { expect, it, vi } from "vitest";

const signOutOfAllAppsResponse = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({ signOutOfAllAppsResponse }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authAppUrl: "https://auth.barrels.test" }),
  getSignedOutUrl: ({ all }: { all?: boolean } = {}) =>
    `https://auth.barrels.test/signed-out${all ? "?all=1" : ""}`,
}));

import { POST } from "./route";

// What a press ends is tested in packages/auth (account-routes.test.ts).
it("uses the shared sign-out with this app's own pages", async () => {
  const answer = new Response(null, { status: 303 });
  signOutOfAllAppsResponse.mockResolvedValue(answer);
  const request = new Request("https://app.barrels.test/auth/logout-all", {
    method: "POST",
  });
  expect(await POST(request)).toBe(answer);
  const [config, passed, options] =
    signOutOfAllAppsResponse.mock.calls[0] ?? [];
  expect(config).toEqual({ authAppUrl: "https://auth.barrels.test" });
  expect(passed).toBe(request);
  expect(String(options.signedOutUrl({ all: true }))).toBe(
    "https://auth.barrels.test/signed-out?all=1"
  );
  expect(String(options.signedOutUrl({ all: false }))).toBe(
    "https://auth.barrels.test/signed-out"
  );
});
