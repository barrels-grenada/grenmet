import { redirect } from "next/navigation";
import { beforeEach, expect, it, vi } from "vitest";
import { loadHolidays, removeHoliday } from "@/lib/hr-setup-holidays";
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
  loadHolidays: vi.fn(),
  removeHoliday: vi.fn(),
  updateHoliday: vi.fn(),
}));

function remove(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  data.set("shown_date", "2027-08-09");
  data.set("shown_name", "Carnival");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return removeHolidayAction("gaa", "h-1", SETUP_FORM_IDLE, data);
}

function stored(change: Record<string, string>) {
  vi.mocked(loadHolidays).mockResolvedValue({
    holidays: [
      { holiday_date: "2027-08-09", id: "h-1", name: "Carnival", ...change },
    ] as never,
    ok: true,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  stored({});
  vi.mocked(removeHoliday).mockResolvedValue({ ok: true, value: null });
});

it("removes a holiday only after the box is ticked, and goes to its year", async () => {
  expect((await remove({})).status).toBe("error");
  expect(removeHoliday).not.toHaveBeenCalled();
  await remove({ sure: "on" });
  expect(loadHolidays).toHaveBeenCalledWith("tok-1", 2027);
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

it.each<Record<string, string>>([
  { name: "Emancipation Day" },
  { holiday_date: "2027-08-10" },
  { id: "h-2" },
])(
  "removes nothing that was changed since the page was opened: %o",
  async (change) => {
    stored(change);
    expect((await remove({ sure: "on" })).message).toContain(
      "changed or removed this holiday since"
    );
    expect(removeHoliday).not.toHaveBeenCalled();
  }
);
