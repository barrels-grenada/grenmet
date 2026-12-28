import { beforeEach, describe, expect, it, vi } from "vitest";
import { BALANCE_IMPORT_IDLE } from "@/lib/balance-import-state";
import { importStaffBalances } from "@/lib/hr-setup-balance-import";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { importBalancesAction } from "./actions";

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
vi.mock("@/lib/hr-setup-balance-import", () => ({
  importStaffBalances: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const CSV = "employee_number,leave_type,balance\nE1,VACATION,12";
const RESULT = {
  applied: false,
  total: 1,
  valid: 1,
  invalid: 0,
  rows: [],
};

function form(values: Record<string, string | File>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const GOOD = { source: "HrPlus report 1 Dec", asOf: "2026-12-01", csv: CSV };

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(importStaffBalances)
    .mockReset()
    .mockResolvedValue({ ok: true, value: RESULT });
});

describe("importBalancesAction", () => {
  it("refuses an organisation the person cannot use", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "no-access",
    } as never);
    const state = await importBalancesAction(
      "other",
      BALANCE_IMPORT_IDLE,
      form({ ...GOOD, intent: "check" })
    );
    expect(state.status).toBe("error");
    expect(importStaffBalances).not.toHaveBeenCalled();
  });

  it("rejects a missing source, date or file before calling the API", async () => {
    for (const bad of [
      { ...GOOD, source: "ab" },
      { ...GOOD, asOf: "" },
      { ...GOOD, csv: "   " },
    ]) {
      const state = await importBalancesAction(
        "gaa",
        BALANCE_IMPORT_IDLE,
        form({ ...bad, intent: "check" })
      );
      expect(state.status).toBe("error");
    }
    expect(importStaffBalances).not.toHaveBeenCalled();
  });

  it("checks without posting on Check file", async () => {
    const state = await importBalancesAction(
      "gaa",
      BALANCE_IMPORT_IDLE,
      form({ ...GOOD, intent: "check" })
    );
    expect(importStaffBalances).toHaveBeenCalledWith("tok-1", "org-1", {
      apply: false,
      asOf: "2026-12-01",
      csv: CSV,
      source: "HrPlus report 1 Dec",
    });
    expect(state.status).toBe("done");
    expect(state.result).toEqual(RESULT);
  });

  it("posts on Post balances and prefers an uploaded file", async () => {
    vi.mocked(importStaffBalances).mockResolvedValue({
      ok: true,
      value: { ...RESULT, applied: true },
    });
    const state = await importBalancesAction(
      "gaa",
      BALANCE_IMPORT_IDLE,
      form({
        ...GOOD,
        csv: "ignored",
        file: new File([CSV], "b.csv", { type: "text/csv" }),
        intent: "apply",
      })
    );
    expect(importStaffBalances).toHaveBeenCalledWith(
      "tok-1",
      "org-1",
      expect.objectContaining({ apply: true, csv: CSV })
    );
    expect(state.message).toBe("Posted 1 opening balance(s).");
  });

  it("reports problem rows as an error", async () => {
    vi.mocked(importStaffBalances).mockResolvedValue({
      ok: true,
      value: { ...RESULT, total: 2, valid: 1, invalid: 1 },
    });
    const state = await importBalancesAction(
      "gaa",
      BALANCE_IMPORT_IDLE,
      form({ ...GOOD, intent: "check" })
    );
    expect(state.status).toBe("error");
    expect(state.message).toContain("1 problem row");
  });

  it("shows the API's refusal and a plain unavailable sentence", async () => {
    vi.mocked(importStaffBalances).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "CSV needs an employee_number column.",
    });
    const refused = await importBalancesAction(
      "gaa",
      BALANCE_IMPORT_IDLE,
      form({ ...GOOD, intent: "check" })
    );
    expect(refused.message).toBe("CSV needs an employee_number column.");
    vi.mocked(importStaffBalances).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    const down = await importBalancesAction(
      "gaa",
      BALANCE_IMPORT_IDLE,
      form({ ...GOOD, intent: "apply" })
    );
    expect(down.status).toBe("error");
    expect(down.message).toContain("Try again");
  });
});
