import { beforeEach, describe, expect, it, vi } from "vitest";

const setDashboardSwitch = vi.hoisted(() => vi.fn());
const reportError = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  })
);
const revalidatePath = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/org-analytics", () => ({ setDashboardSwitch }));
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({ getSession }));

import { setDashboardSwitchAction } from "./actions";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set("organisation_id", "org_1");
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

async function outcome(data: FormData): Promise<string> {
  try {
    await setDashboardSwitchAction(data);
  } catch (error) {
    return (error as Error).message;
  }
  return "no redirect";
}

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({ accessToken: "access" });
  setDashboardSwitch.mockResolvedValue({ enabled: true });
});

describe("setDashboardSwitchAction", () => {
  it("switches on and comes back to the page with the outcome", async () => {
    expect(await outcome(form({ enabled: "on" }))).toBe(
      "REDIRECT:/organisations/org_1/analytics?switch=on"
    );
    expect(setDashboardSwitch).toHaveBeenCalledWith("access", "org_1", true);
  });

  it("switches off when the field is missing", async () => {
    expect(await outcome(form({}))).toBe(
      "REDIRECT:/organisations/org_1/analytics?switch=off"
    );
    expect(setDashboardSwitch).toHaveBeenCalledWith("access", "org_1", false);
  });

  it("reports a failure and says so on the page", async () => {
    setDashboardSwitch.mockRejectedValue(
      Object.assign(new Error("no"), { data: {}, status: 403 })
    );
    expect(await outcome(form({ enabled: "on" }))).toBe(
      "REDIRECT:/organisations/org_1/analytics?switch=failed"
    );
    expect(reportError).toHaveBeenCalled();
  });

  it("sends a signed-out caller to sign in, and refuses a malformed organisation", async () => {
    getSession.mockResolvedValue(null);
    expect(await outcome(form({}))).toContain("REDIRECT:");
    expect(setDashboardSwitch).not.toHaveBeenCalled();
    getSession.mockResolvedValue({ accessToken: "access" });
    const bad = new FormData();
    bad.set("organisation_id", "../x");
    expect(await outcome(bad)).toBe("REDIRECT:/organisations");
    expect(setDashboardSwitch).not.toHaveBeenCalled();
  });
});
