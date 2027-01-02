import { AuthApiError } from "@barrelsgd/auth";
import { beforeEach, expect, it, vi } from "vitest";
import { sendAccess } from "@/lib/hr-staff-access";

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({
  requestApiClient: vi.fn(async () => ({})),
}));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

const refusedWith = (status: number) =>
  sendAccess("test", "tok", () =>
    Promise.reject(
      Object.assign(Object.create(AuthApiError.prototype), {
        detail: "The API says why.",
        status,
      })
    )
  );

it.each([
  [404, "stale"],
  [409, "stale"],
  [422, "refused"],
])("answers %i as %s with the API's sentence", async (status, reason) => {
  expect(await refusedWith(status)).toEqual({
    ok: false,
    reason,
    message: "The API says why.",
  });
});
