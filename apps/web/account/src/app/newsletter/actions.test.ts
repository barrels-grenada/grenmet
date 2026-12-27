import { beforeEach, describe, expect, it, vi } from "vitest";

const { redirect, reportError, setNewsletter } = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
  reportError: vi.fn(),
  setNewsletter: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "ann" })),
}));
vi.mock("@/lib/newsletter-api", () => ({ setNewsletter }));

import { newsletterSwitchAction } from "./actions";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  data.set("account", "ann");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  redirect.mockClear();
  reportError.mockClear();
  setNewsletter.mockReset();
});

describe("newsletterSwitchAction", () => {
  it("switches on only when the box is ticked", async () => {
    setNewsletter.mockResolvedValue({});
    await expect(
      newsletterSwitchAction(form({ newsletter: "on" }))
    ).rejects.toThrow("REDIRECT /?newsletter=on");
    expect(setNewsletter).toHaveBeenCalledWith("tok-1", true);
  });

  it("switches off when the box is not ticked", async () => {
    setNewsletter.mockResolvedValue({});
    await expect(newsletterSwitchAction(form({}))).rejects.toThrow(
      "REDIRECT /?newsletter=off"
    );
    expect(setNewsletter).toHaveBeenCalledWith("tok-1", false);
  });

  it.each(["ben", ""])(
    "changes nothing from a page of another account (%j)",
    async (account) => {
      await expect(
        newsletterSwitchAction(form({ account, newsletter: "on" }))
      ).rejects.toThrow("REDIRECT /?newsletter=other-account");
      expect(setNewsletter).not.toHaveBeenCalled();
    }
  );

  it("reports a failed save and says so", async () => {
    setNewsletter.mockRejectedValue(new Error("down"));
    await expect(
      newsletterSwitchAction(form({ newsletter: "on" }))
    ).rejects.toThrow("REDIRECT /?newsletter=failed");
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
