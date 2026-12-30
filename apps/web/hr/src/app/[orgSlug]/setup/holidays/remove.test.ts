import { redirect } from "next/navigation";
import { beforeEach, expect, it, vi } from "vitest";
import { removeHoliday } from "@/lib/hr-setup-holidays";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { removeHolidayAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "org-1", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-setup-holidays", () => ({
  createHoliday: vi.fn(),
  removeHoliday: vi.fn(),
  updateHoliday: vi.fn(),
}));

function remove(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return removeHolidayAction("gaa", "h-1", SETUP_FORM_IDLE, data);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(removeHoliday).mockResolvedValue({ ok: true, value: null });
});

it("removes a holiday only after the box is ticked, and goes to its year", async () => {
  expect((await remove({ year: "2027" })).status).toBe("error");
  expect(removeHoliday).not.toHaveBeenCalled();
  await remove({ sure: "on", year: "2027" });
  expect(removeHoliday).toHaveBeenCalledWith("tok-1", "h-1");
  expect(redirect).toHaveBeenCalledWith(
    "/gaa/setup/holidays?removed=1&year=2027"
  );
});

it("says what the API refused, and stays", async () => {
  vi.mocked(removeHoliday).mockResolvedValue({
    message: "Not allowed.",
    ok: false,
    reason: "refused",
  });
  expect((await remove({ sure: "on" })).message).toBe("Not allowed.");
  expect(redirect).not.toHaveBeenCalled();
});
