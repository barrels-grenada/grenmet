import { beforeEach, expect, it, vi } from "vitest";
import {
  loadMyWeek,
  proposeCorrection,
  saveAttendance,
  submitAttendance,
} from "@/lib/hr-attendance";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { correctAttendanceAction, recordAttendanceAction } from "./actions";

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
vi.mock("@/lib/hr-attendance", () => ({
  loadMyWeek: vi.fn(),
  proposeCorrection: vi.fn(),
  saveAttendance: vi.fn(),
  submitAttendance: vi.fn(),
}));

const SHIFT = {
  attendance_id: "att-1",
  review_status: null as string | null,
  roster_assignment_id: "ra-1",
  shift_date: "2026-12-28",
};
const SENT = { ok: true as const, value: { rules: [] as string[] } };
const HELD = { ok: true as const, value: { rules: ["Too long"] } };

function week(shift: object = {}) {
  vi.mocked(loadMyWeek).mockResolvedValue({
    ok: true,
    value: { shifts: [{ ...SHIFT, ...shift }] } as never,
  });
}

function form(values: Record<string, string> = {}, account = "me") {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    arrived_at: "2026-12-28T05:30",
    break_minutes: "30",
    departed_at: "2026-12-28T14:00",
    page_account: account,
    revision: "2",
    roster_assignment_id: "ra-1",
    shift_date: "2026-12-28",
    step: "save",
    ...values,
  })) {
    data.set(key, value);
  }
  return data;
}

const record = (data: FormData) =>
  recordAttendanceAction("gaa", SETUP_FORM_IDLE, data);
const correct = (data: FormData) =>
  correctAttendanceAction("gaa", SETUP_FORM_IDLE, data);

beforeEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  week();
  vi.mocked(saveAttendance).mockResolvedValue({
    ok: true,
    value: { attendance_id: "att-1", revision: 3 } as never,
  });
  vi.mocked(submitAttendance).mockResolvedValue(SENT);
  vi.mocked(proposeCorrection).mockResolvedValue(SENT);
});

it("saves the typed times in Grenada time and sends nothing", async () => {
  expect((await record(form())).status).toBe("done");
  expect(saveAttendance).toHaveBeenCalledWith("tok-1", {
    arrived_at: "2026-12-28T05:30:00-04:00",
    break_minutes: 30,
    departed_at: "2026-12-28T14:00:00-04:00",
    expected_revision: 2,
    notes: null,
    roster_assignment_id: "ra-1",
  });
  expect(submitAttendance).not.toHaveBeenCalled();
});

it("marks an arrival with the time of the server, whatever was typed", async () => {
  vi.useFakeTimers({ now: new Date("2026-12-28T09:41:30Z") });
  await record(form({ arrived_at: "", departed_at: "", step: "arrive" }));
  expect(saveAttendance).toHaveBeenCalledWith(
    "tok-1",
    expect.objectContaining({
      arrived_at: "2026-12-28T05:41:00-04:00",
      departed_at: null,
    })
  );
});

it("sends the revision that the saving gave back", async () => {
  expect((await record(form({ step: "send" }))).message).toBe(
    "Sent to your supervisor."
  );
  expect(submitAttendance).toHaveBeenCalledWith("tok-1", "att-1", 3, "");
});

it("says that the times are saved when a roster rule holds the shift back", async () => {
  vi.mocked(submitAttendance).mockResolvedValue(HELD);
  const held = await record(form({ step: "send" }));
  expect(held).toMatchObject({ rules: ["Too long"], status: "error" });
  const short = await recordAttendanceAction(
    "gaa",
    held,
    form({ rule_reason: "ok", step: "send" })
  );
  expect(short.rules).toEqual(["Too long"]);
  expect(submitAttendance).toHaveBeenCalledTimes(1);
});

it.each<Record<string, string>>([
  { arrived_at: "" },
  { departed_at: "2026-12-28T05:30" },
  { departed_at: "2026-12-31T05:30" },
  { break_minutes: "1.5" },
  { break_minutes: "-1" },
  { departed_at: "", step: "send" },
  { notes: "x".repeat(501) },
  { revision: "x" },
  { shift_date: "yesterday" },
  { roster_assignment_id: "somebody-elses" },
])("refuses %o and writes nothing", async (values) => {
  expect((await record(form(values))).status).toBe("error");
  expect(saveAttendance).not.toHaveBeenCalled();
});

it("does nothing for a page that somebody else opened", async () => {
  expect((await record(form({}, "another"))).status).toBe("error");
  expect(loadMyWeek).not.toHaveBeenCalled();
});

it("corrects only a shift that was sent, with a reason", async () => {
  expect((await correct(form({ reason: "Wrong hour" }))).status).toBe("error");
  week({ review_status: "APPROVED" });
  expect((await correct(form())).status).toBe("error");
  expect(proposeCorrection).not.toHaveBeenCalled();
  expect((await correct(form({ reason: "Wrong hour" }))).status).toBe("done");
  expect(proposeCorrection).toHaveBeenCalledWith(
    "tok-1",
    "att-1",
    expect.objectContaining({ expected_revision: 2, reason: "Wrong hour" })
  );
  vi.mocked(proposeCorrection).mockResolvedValue(HELD);
  expect((await correct(form({ reason: "Wrong hour" }))).rules).toEqual([
    "Too long",
  ]);
});
