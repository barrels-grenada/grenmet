import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/studio-api", () => ({ createMyBusiness: vi.fn() }));

import { getSession } from "@/lib/session";
import { createMyBusiness } from "@/lib/studio-api";
import { startBusinessAction } from "./actions";

const IDLE = { status: "idle" } as const;
const KEY = "99999999-9999-4999-8999-999999999999";
const VALID = {
  name: "  Glow Nail Studio ",
  town: "St. George's",
  businessType: "beauty",
  template: "nails",
  turnstileToken: "tok-1",
  idempotencyKey: KEY,
};

function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ ...VALID, ...values })) {
    data.set(key, value);
  }
  return data;
}

const RECEIPT = {
  organisation_id: "org_0123456789abcdef",
  slug: "glow-nail-studio",
  public_slug: "glow-nail-studio",
  display_name: "Glow Nail Studio",
  business_type: "beauty" as const,
  template: "nails" as const,
  trial_ends_at: "2026-12-28T00:00:00Z",
  name_flagged: false,
};

beforeEach(() => {
  vi.mocked(getSession).mockResolvedValue(session);
  vi.mocked(createMyBusiness).mockReset();
  reportError.mockReset();
});

describe("startBusinessAction", () => {
  it("creates the business with the typed values and opens its Today page", async () => {
    vi.mocked(createMyBusiness).mockResolvedValue(RECEIPT);

    await expect(startBusinessAction(IDLE, form())).rejects.toHaveProperty(
      "message",
      "NEXT_REDIRECT /studio/glow-nail-studio"
    );
    expect(createMyBusiness).toHaveBeenCalledWith("tok", KEY, {
      name: "Glow Nail Studio",
      business_type: "beauty",
      town: "St. George's",
      template: "nails",
      turnstile_token: "tok-1",
    });
  });

  it("sends no template and no town when none were given", async () => {
    vi.mocked(createMyBusiness).mockResolvedValue(RECEIPT);

    await expect(
      startBusinessAction(
        IDLE,
        form({
          template: "",
          town: " ",
          businessType: "auto",
          turnstileToken: "",
        })
      )
    ).rejects.toThrow("NEXT_REDIRECT");
    expect(vi.mocked(createMyBusiness).mock.calls[0]?.[2]).toMatchObject({
      business_type: "auto",
      town: null,
      template: null,
      turnstile_token: null,
    });
  });

  it.each([
    [{ name: " " }, "Enter your business name."],
    [{ businessType: "spaceship" }, "Choose what kind of business it is."],
    [{ template: "made-up" }, "Choose a starting list of services, or none."],
    [{ idempotencyKey: "not-a-key" }, "Reload the page and try again."],
  ])("refuses %o before calling the API", async (values, message) => {
    const result = await startBusinessAction(IDLE, form(values));

    expect(result).toMatchObject({ status: "error", kind: "invalid", message });
    expect(createMyBusiness).not.toHaveBeenCalled();
  });

  it("passes on the API's sentence for a second business, unreported", async () => {
    vi.mocked(createMyBusiness).mockRejectedValue(
      apiError(409, {
        detail:
          "This account already has a business. Barrels staff can add another.",
      })
    );

    const result = await startBusinessAction(IDLE, form());

    expect(result).toMatchObject({
      status: "error",
      kind: "conflict",
      message:
        "This account already has a business. Barrels staff can add another.",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a server fault and keeps the key (unavailable)", async () => {
    vi.mocked(createMyBusiness).mockRejectedValue(apiError(503));

    const result = await startBusinessAction(IDLE, form());

    expect(result).toMatchObject({ status: "error", kind: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "bookings-signup"
    );
  });

  it("sends a signed-out person to sign in and back here", async () => {
    vi.mocked(getSession).mockResolvedValue(null);

    await expect(startBusinessAction(IDLE, form())).rejects.toHaveProperty(
      "message",
      "NEXT_REDIRECT /signin?returnTo=%2Fstudio%2Fsignup"
    );
  });
});
