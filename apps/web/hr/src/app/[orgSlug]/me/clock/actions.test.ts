import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clockAtSite } from "@/lib/hr-clock";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { clockAction } from "./actions";

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ "next-action": "abc" })),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-clock", () => ({ clockAtSite: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "SELF" as const };
const IDLE = { status: "idle" as const, message: "" };
const KEY = "clock-11111111-1111-4111-8111-111111111111";

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.mocked(revalidatePath).mockReset();
  vi.mocked(clockAtSite).mockReset();
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
});

describe("clockAction", () => {
  it("posts the code with the key and returns the result", async () => {
    vi.mocked(clockAtSite).mockResolvedValue({
      ok: true,
      result: { action: "ARRIVED" } as never,
    });
    const state = await clockAction(
      "gaa",
      IDLE,
      form({ code: " clock-code-1 ", idempotency_key: KEY })
    );
    expect(clockAtSite).toHaveBeenCalledWith("tok-1", "clock-code-1", KEY);
    expect(state.status).toBe("done");
    expect(state.result).toEqual({ action: "ARRIVED" });
  });

  it("sends a different key for each of two consecutive punches", async () => {
    vi.mocked(clockAtSite).mockResolvedValue({
      ok: true,
      result: { action: "ARRIVED" } as never,
    });
    const first = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(first.nextKey).toBeDefined();
    expect(first.nextKey).not.toBe(KEY);
    await clockAction(
      "gaa",
      first,
      form({ code: "clock-code-1", idempotency_key: first.nextKey as string })
    );
    const keys = vi.mocked(clockAtSite).mock.calls.map((call) => call[2]);
    expect(keys[0]).toBe(KEY);
    expect(keys[1]).toBe(first.nextKey);
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("keeps the same key when the outcome is unknown", async () => {
    vi.mocked(clockAtSite).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(state.nextKey).toBe(KEY);
  });

  it("refuses a foreign slug before any write", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    } as never);
    const state = await clockAction(
      "other",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(state.status).toBe("error");
    expect(clockAtSite).not.toHaveBeenCalled();
  });

  it("refuses a short code and a bad key without calling the API", async () => {
    const short = await clockAction(
      "gaa",
      IDLE,
      form({ code: "abc", idempotency_key: KEY })
    );
    const noKey = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1" })
    );
    expect(short.status).toBe("error");
    expect(noKey.status).toBe("error");
    expect(clockAtSite).not.toHaveBeenCalled();
  });

  it("shows a refusal and an unavailable failure in words", async () => {
    vi.mocked(clockAtSite).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "You have no rostered shift to clock in to now.",
    });
    const refused = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(refused.message).toBe(
      "You have no rostered shift to clock in to now."
    );
    vi.mocked(clockAtSite).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    const down = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(down.message).toContain("Try again");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("sends a fresh key after a refusal", async () => {
    vi.mocked(clockAtSite).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "No shift.",
    });
    const state = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(state.status).toBe("error");
    expect(state.nextKey).toBeDefined();
    expect(state.nextKey).not.toBe(KEY);
  });

  it("echoes the key back after a short-code error and does not call the API", async () => {
    const state = await clockAction(
      "gaa",
      IDLE,
      form({ code: "abc", idempotency_key: KEY })
    );
    expect(state.status).toBe("error");
    expect(state.nextKey).toBe(KEY);
    expect(clockAtSite).not.toHaveBeenCalled();
  });

  it("holds the key within a minute of an unknown outcome and replaces it after", async () => {
    vi.mocked(clockAtSite).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const first = await clockAction(
      "gaa",
      IDLE,
      form({ code: "clock-code-1", idempotency_key: KEY })
    );
    expect(first.keyHeldAt).toBeGreaterThan(0);
    const soon = await clockAction(
      "gaa",
      first,
      form({
        code: "clock-code-1",
        idempotency_key: KEY,
        key_held_at: String(Date.now() - 30_000),
      })
    );
    expect(vi.mocked(clockAtSite).mock.calls[1]?.[2]).toBe(KEY);
    expect(soon.nextKey).toBe(KEY);
    const late = await clockAction(
      "gaa",
      soon,
      form({
        code: "clock-code-1",
        idempotency_key: KEY,
        key_held_at: String(Date.now() - 61_000),
      })
    );
    const sent = vi.mocked(clockAtSite).mock.calls[2]?.[2];
    expect(sent).not.toBe(KEY);
    expect(late.nextKey).toBe(sent);
    expect(late.keyHeldAt).toBeGreaterThan(Date.now() - 5000);
  });
});

describe("clockAction for another account's page", () => {
  it("clocks nobody and hands the same key back", async () => {
    const data = new FormData();
    data.set("page_account", "somebody-else");
    data.set("code", "clock-code-1");
    data.set("idempotency_key", "clock-aaaaaaaa");
    data.set("key_held_at", "1700000000000");
    const state = await clockAction(
      "gaa",
      { message: "", status: "idle" },
      data
    );
    expect(state).toMatchObject({
      keyHeldAt: 1_700_000_000_000,
      nextKey: "clock-aaaaaaaa",
      status: "error",
    });
    expect(clockAtSite).not.toHaveBeenCalled();
  });
});
