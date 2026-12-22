import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const auth = vi.hoisted(() => ({ authApiFetch: vi.fn() }));
vi.mock("@barrelsgd/auth/server", () => auth);
vi.mock("./auth-config", () => ({ getAuthConfig: () => ({}) }));

import { recordCapPostEventReview } from "./admin-writes";

const ALERT = "11111111-2222-4333-8444-555555555555";

beforeEach(() => {
  vi.clearAllMocks();
  auth.authApiFetch.mockResolvedValue({});
});

describe("recordCapPostEventReview", () => {
  it("posts the note to the alert's post-event reviews with the staff token, never cached", async () => {
    await recordCapPostEventReview("token-test", ALERT, {
      body: "Rain gauges passed the warning level twice.",
    });
    expect(auth.authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      `/cap/alerts/${ALERT}/post-event-reviews`,
      expect.anything(),
      {
        accessToken: "token-test",
        body: { body: "Rain gauges passed the warning level twice." },
        cache: "no-store",
        method: "POST",
      }
    );
  });

  it("escapes the alert id in the path, so a crafted id cannot reach another endpoint", async () => {
    await recordCapPostEventReview("token-test", "../x?y", { body: "Note" });
    expect(auth.authApiFetch).toHaveBeenCalledWith(
      expect.anything(),
      "/cap/alerts/..%2Fx%3Fy/post-event-reviews",
      expect.anything(),
      expect.anything()
    );
  });
});
