import { afterEach, expect, it, vi } from "vitest";

const listAccountApps = vi.hoisted(() => vi.fn());
vi.mock("@/env", () => ({
  env: { ACCOUNT_APP_URL: "https://account.staging.barrels.gd" },
}));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({
  getEffectiveAccess: vi.fn(),
  readSessionCookie: vi.fn(async () => "session"),
}));
vi.mock("@/lib/account-apps", () => ({ listAccountApps }));
vi.mock("@/lib/account-organisations", () => ({ bearerClient: () => ({}) }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

import { listWorkApps } from "./work";

afterEach(() => vi.clearAllMocks());

it("keeps the apps that came with the job, at their address here", async () => {
  const app = { can_leave: false, joined: true };
  listAccountApps.mockResolvedValue([
    {
      ...app,
      key: "gaa-admin",
      label: "GMS Admin",
      url: "https://gms.staging.barrels.gd",
    },
    {
      ...app,
      can_leave: true,
      key: "events",
      label: "Events",
      url: "https://e",
    },
    { ...app, joined: false, key: "ops", label: "Ops", url: "https://o" },
    { ...app, key: "hr", label: "HR", url: "http://localhost:3016" },
  ]);
  expect(await listWorkApps()).toEqual([
    expect.objectContaining({
      href: "https://gms.staging.barrels.gd",
      name: "GMS Admin",
    }),
  ]);
});
