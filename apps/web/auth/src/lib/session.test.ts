import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  endReplacedSession: vi.fn(),
  readSessionCookie: vi.fn(),
  writeSessionCookie: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => server);
vi.mock("./auth-config", () => ({ getAuthConfig: () => "config" }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("./report-error", () => ({ reportError }));

import { writeSessionCookie } from "./session";

beforeEach(() => {
  vi.resetAllMocks();
  server.endReplacedSession.mockResolvedValue(undefined);
});

it("ends the sign-in that a new one replaces, once the new one is in", async () => {
  server.readSessionCookie.mockResolvedValue("before");
  await writeSessionCookie("after", "2027-01-01T00:00:00Z");
  expect(server.writeSessionCookie).toHaveBeenCalledWith(
    "config",
    "after",
    "2027-01-01T00:00:00Z"
  );
  expect(server.endReplacedSession).toHaveBeenCalledWith(
    "config",
    "before",
    "after"
  );
  expect(
    server.writeSessionCookie.mock.invocationCallOrder[0] ?? 0
  ).toBeLessThan(server.endReplacedSession.mock.invocationCallOrder[0] ?? 0);
});

it.each([null, "after"])("ends nothing when there was %s", async (before) => {
  server.readSessionCookie.mockResolvedValue(before);
  await writeSessionCookie("after", "2027-01-01T00:00:00Z");
  expect(server.endReplacedSession).not.toHaveBeenCalled();
});

it.each([
  [1, 0],
  [2, 1],
])(
  "lets the person in after %i failures and reports %i",
  async (failures, reports) => {
    server.readSessionCookie.mockResolvedValue("before");
    for (let count = 0; count < failures; count += 1) {
      server.endReplacedSession.mockRejectedValueOnce(
        new AuthApiError(503, "down")
      );
    }
    server.endReplacedSession.mockResolvedValue(undefined);
    await writeSessionCookie("after", "2027-01-01T00:00:00Z");
    expect(server.endReplacedSession).toHaveBeenCalledTimes(2);
    expect(reportError).toHaveBeenCalledTimes(reports);
  }
);
