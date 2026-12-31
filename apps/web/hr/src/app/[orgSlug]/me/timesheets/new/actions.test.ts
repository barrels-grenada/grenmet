import { beforeEach, expect, it, vi } from "vitest";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import {
  deleteDraft,
  loadPlannedShifts,
  sendTimesheet,
} from "@/lib/hr-timesheet-write";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { deleteDraftAction } from "../actions";
import { sendTimesheetAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`to ${to}`);
  }),
}));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "org-1", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-timesheet-write", () => ({
  deleteDraft: vi.fn(),
  loadPlannedShifts: vi.fn(),
  sendTimesheet: vi.fn(),
}));

const UUID = "11111111-1111-4111-8111-111111111111";

function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    "break-0": "0.5",
    "date-0": "2026-12-28",
    "date-1": "2026-12-29",
    from: "2026-12-27",
    "out-1": "on",
    page_account: "me",
    "remarks-0": "",
    rows: "3",
    sign_consent: "on",
    signature_version: UUID,
    to: "2027-01-02",
    "worked-0": "8",
    "worked-1": "8",
    ...values,
  })) {
    data.set(key, value);
  }
  return data;
}

const send = (data: FormData) =>
  sendTimesheetAction("gaa", SETUP_FORM_IDLE, data);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMyEmployment).mockResolvedValue({
    employment: { department_id: "gms" } as never,
    ok: true,
  });
  vi.mocked(loadPlannedShifts).mockResolvedValue({
    ok: true,
    value: [{ entry_date: "2026-12-28", roster_hours: "8.50" }] as never,
  });
  vi.mocked(sendTimesheet).mockResolvedValue({
    ok: true,
    value: { rules: [] },
  });
});

it("sends the days that were kept, with the planned hours of the roster", async () => {
  await expect(send(form())).rejects.toThrow("to /gaa/me/timesheets?done=sent");
  expect(sendTimesheet).toHaveBeenCalledWith("tok-1", {
    departmentId: "gms",
    entries: [
      {
        actual_hours: "8",
        break_hours: "0.5",
        comments: null,
        entry_date: "2026-12-28",
        roster_hours: "8.50",
      },
    ],
    from: "2026-12-27",
    ruleReason: "",
    signatureVersion: UUID,
    to: "2027-01-02",
  });
});

it.each<Record<string, string>>([
  { sign_consent: "" },
  { signature_version: "" },
  { to: "2027-03-01" },
  { "out-0": "on" },
  { "worked-0": "30" },
  { "worked-2": "4" },
  { rule_reason: "ok" },
])("refuses %o and sends nothing", async (values) => {
  expect((await send(form(values))).status).toBe("error");
  expect(sendTimesheet).not.toHaveBeenCalled();
});

it("comes back with the roster rules, and with a refusal in the API's words", async () => {
  vi.mocked(sendTimesheet).mockResolvedValueOnce({
    ok: true,
    value: { rules: ["Too long"] },
  });
  expect((await send(form())).rules).toEqual(["Too long"]);
  vi.mocked(sendTimesheet).mockResolvedValueOnce({
    message: "Self-submission is off",
    ok: false,
    reason: "refused",
  });
  expect((await send(form())).message).toBe("Self-submission is off");
});

it("deletes a draft that the form names by its id", async () => {
  vi.mocked(deleteDraft).mockResolvedValue({ ok: true, value: null });
  const remove = (id: string) =>
    deleteDraftAction("gaa", SETUP_FORM_IDLE, form({ timesheet_id: id }));
  expect((await remove("../x")).status).toBe("error");
  expect(deleteDraft).not.toHaveBeenCalled();
  await expect(remove(UUID)).rejects.toThrow("done=deleted");
  expect(deleteDraft).toHaveBeenCalledWith("tok-1", UUID);
});
