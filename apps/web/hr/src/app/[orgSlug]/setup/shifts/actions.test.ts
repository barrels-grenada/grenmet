import { beforeEach, describe, expect, it, vi } from "vitest";
import { createShiftType, updateShiftType } from "@/lib/hr-setup-shifts";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { saveShiftAction } from "./actions";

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
vi.mock("@/lib/hr-setup-shifts", () => ({
  createShiftType: vi.fn(),
  updateShiftType: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const SAVED = { ok: true as const, value: { label: "Day" } as never };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const FIELDS = {
  code: "d1",
  label: "Day",
  category: "WORK",
  start: "06:00",
  end: "14:00",
};

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(createShiftType).mockReset().mockResolvedValue(SAVED);
  vi.mocked(updateShiftType).mockReset().mockResolvedValue(SAVED);
});

describe("saveShiftAction", () => {
  it("adds a shift type with the typed code", async () => {
    expect(await saveShiftAction("gaa", "", IDLE, form(FIELDS))).toEqual({
      status: "done",
      message: "Day saved.",
    });
    expect(createShiftType).toHaveBeenCalledWith(
      "tok-1",
      "D1",
      expect.objectContaining({ startTime: "06:00", endTime: "14:00" })
    );
  });

  it("edits by the code in the path, ignoring the form's code", async () => {
    await saveShiftAction("gaa", "N1", IDLE, form(FIELDS));
    expect(updateShiftType).toHaveBeenCalledWith(
      "tok-1",
      "N1",
      expect.anything()
    );
    expect(createShiftType).not.toHaveBeenCalled();
  });

  it("refuses a foreign slug, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await saveShiftAction("other", "", IDLE, form(FIELDS));
    expect(state.status).toBe("error");
    expect(createShiftType).not.toHaveBeenCalled();
  });

  it("shows a forbidden refusal and a failure plainly", async () => {
    vi.mocked(createShiftType).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Insufficient permission",
    });
    expect(await saveShiftAction("gaa", "", IDLE, form(FIELDS))).toEqual({
      status: "error",
      message: "Insufficient permission",
    });
    vi.mocked(createShiftType).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    const state = await saveShiftAction("gaa", "", IDLE, form(FIELDS));
    expect(state.message).toContain("could not save this shift type");
  });

  it("rejects a work shift without times before any call", async () => {
    const state = await saveShiftAction(
      "gaa",
      "",
      IDLE,
      form({ ...FIELDS, start: "" })
    );
    expect(state.status).toBe("error");
    expect(createShiftType).not.toHaveBeenCalled();
  });
});
