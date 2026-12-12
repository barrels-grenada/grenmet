import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), terms: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch: mocks.fetch }));
vi.mock("@/lib/auth-config", () => ({
  authConfig: {},
  APP_AUTH_PATH: "/auth/apps/events",
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/terms", () => ({ currentTermsVersions: mocks.terms }));

import { POST } from "./route";

const request = () =>
  new Request("http://localhost/auth/email-code/start", {
    body: JSON.stringify({ email: "person@example.com" }),
    method: "POST",
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetch.mockResolvedValue({ message: "sent" });
});

it("sends the current Terms and Privacy versions with the code request", async () => {
  mocks.terms.mockResolvedValue({
    privacy_version: "2026-12-10",
    terms_version: "2026-12-10",
  });
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(mocks.fetch).toHaveBeenCalledWith(
    {},
    "/auth/apps/events/email-code/start",
    expect.anything(),
    {
      body: {
        email: "person@example.com",
        first_name: undefined,
        last_name: undefined,
        privacy_version: "2026-12-10",
        terms_version: "2026-12-10",
      },
      method: "POST",
    }
  );
});

it("still asks for a code when the versions could not be read", async () => {
  mocks.terms.mockResolvedValue({});
  const response = await POST(request());
  expect(response.status).toBe(200);
  const body = mocks.fetch.mock.calls[0]?.[3].body;
  expect(body).not.toHaveProperty("terms_version");
});
