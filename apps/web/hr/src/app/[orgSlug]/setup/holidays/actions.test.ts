import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHoliday, updateHoliday } from "@/lib/hr-setup-holidays";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { saveHolidayAction } from "./actions";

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
vi.mock("@/lib/hr-setup-holidays", () => ({
  createHoliday: vi.fn(),
  updateHoliday: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const SAVED = { ok: true as const, value: { name: "Carnival" } as never };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const FIELDS = { name: "Carnival", date: "2027-08-09", recurring: "on" };

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(createHoliday).mockReset().mockResolvedValue(SAVED);
  vi.mocked(updateHoliday).mockReset().mockResolvedValue(SAVED);
});

describe("saveHolidayAction", () => {
  it("adds, or edits when an id is given", async () => {
    expect(await saveHolidayAction("gaa", "", IDLE, form(FIELDS))).toEqual({
      status: "done",
      message: "Carnival saved.",
    });
    expect(createHoliday).toHaveBeenCalledWith("tok-1", {
      date: "2027-08-09",
      isRecurring: true,
      name: "Carnival",
      needsVerification: false,
      source: null,
    });
    await saveHolidayAction("gaa", "h-1", IDLE, form(FIELDS));
    expect(updateHoliday).toHaveBeenCalledWith(
      "tok-1",
      "h-1",
      expect.anything()
    );
  });

  it("refuses a foreign slug, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "no-access",
      organisations: [ORG],
    } as never);
    const state = await saveHolidayAction("other", "", IDLE, form(FIELDS));
    expect(state.status).toBe("error");
    expect(createHoliday).not.toHaveBeenCalled();
  });

  it("shows the API's refusal (forbidden or duplicate date) and failures plainly", async () => {
    vi.mocked(createHoliday).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Insufficient permission",
    });
    expect(await saveHolidayAction("gaa", "", IDLE, form(FIELDS))).toEqual({
      status: "error",
      message: "Insufficient permission",
    });
    vi.mocked(createHoliday).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    const state = await saveHolidayAction("gaa", "", IDLE, form(FIELDS));
    expect(state.message).toContain("could not save this holiday");
  });

  it("rejects an impossible date before any call", async () => {
    const state = await saveHolidayAction(
      "gaa",
      "",
      IDLE,
      form({ ...FIELDS, date: "2027-02-30" })
    );
    expect(state.status).toBe("error");
    expect(createHoliday).not.toHaveBeenCalled();
  });
});
