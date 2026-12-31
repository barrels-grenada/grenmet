import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import {
  absenceWrites,
  deleteDraft,
  exchangeWrites,
  findAbsence,
  findExchange,
  loadStatusReport,
  statusWrites,
} from "@/lib/hr-filed-forms";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import type { SetupFormState } from "@/lib/setup-form-state";
import { saveAbsenteeAction } from "./absentee/actions";
import { deleteDraftAction } from "./actions";
import { saveExchangeAction } from "./shift-exchange/actions";
import { saveStatusAction } from "./status/actions";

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
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async (_token: string, slug: string) =>
    slug === "gaa"
      ? { organisation: { id: "org-1", slug: "gaa" }, state: "granted" }
      : { state: "not-granted" }
  ),
}));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-co-approvers", () => ({ loadCoApproverChoices: vi.fn() }));
vi.mock("@/lib/hr-daily-status", () => ({ loadStatusStaffing: vi.fn() }));
vi.mock("@/lib/hr-filed-forms", () => ({
  absenceWrites: vi.fn(),
  deleteDraft: vi.fn(),
  exchangeWrites: vi.fn(),
  findAbsence: vi.fn(),
  findExchange: vi.fn(),
  loadStatusReport: vi.fn(),
  statusWrites: vi.fn(),
}));

const ME = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
const OTHER = "66666666-6666-4666-8666-666666666666";
const FORM = "44444444-4444-4444-8444-444444444444";
const VERSION = "55555555-5555-4555-8555-555555555555";
const SAVED = { ok: true, value: { id: FORM, updated_at: "t9" } } as const;
const DOWN = { ok: false, reason: "unavailable" } as const;
const IDLE: SetupFormState = { message: "", status: "idle" };
const SIGNING = {
  intent: "send",
  org_slug: "gaa",
  page_account: ME,
  sign_consent: "on",
  signature_version: VERSION,
};

const writes = {
  create: vi.fn(),
  submit: vi.fn(),
  update: vi.fn(),
};

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries({ ...SIGNING, ...values })) {
    data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const write of Object.values(writes)) {
    write.mockResolvedValue(SAVED);
  }
  vi.mocked(absenceWrites).mockReturnValue(writes);
  vi.mocked(exchangeWrites).mockReturnValue(writes);
  vi.mocked(statusWrites).mockReturnValue(writes);
  vi.mocked(loadMyEmployment).mockResolvedValue({
    employment: { department_id: "met" } as never,
    ok: true,
  });
  vi.mocked(loadCoApproverChoices).mockResolvedValue({
    choices: [{ name: "Bo", userId: COLLEAGUE }],
    ok: true,
  });
});

describe("absentee report", () => {
  const save = (values: Record<string, string> = {}) =>
    saveAbsenteeAction(
      IDLE,
      form({
        contact_attempted: "on",
        contact_method: "Phone",
        department_id: "ops",
        end_time: "06:00",
        reason: "TIME_OFF",
        report_date: "2026-12-15",
        start_time: "22:00",
        ...values,
      })
    );
  const change = (values: Record<string, string> = {}) =>
    save({ form_id: FORM, shown_at: "t1", ...values });
  const holds = (overrides: Record<string, unknown> = {}) =>
    vi.mocked(findAbsence).mockResolvedValue({
      ok: true,
      value: {
        department_id: "met",
        id: FORM,
        replacement_arranged: true,
        replacement_user_id: OTHER,
        status: "RETURNED",
        submitted_by_user_id: ME,
        updated_at: "t1",
        user_id: ME,
        ...overrides,
      } as never,
    });

  it("signs and sends a new one for the person's own department", async () => {
    await expect(save()).rejects.toThrow("to /gaa/forms/absentee?done=sent");
    expect(writes.create).toHaveBeenCalledWith({
      absence_end_time: "06:00",
      absence_start_time: "22:00",
      as_draft: false,
      co_approver_user_ids: [],
      contact_attempted: true,
      contact_method: "Phone",
      department_id: "met",
      expected_shift_code: null,
      notes: null,
      reason: "TIME_OFF",
      report_date: "2026-12-15",
      signature_version: VERSION,
      user_id: ME,
    });
  });

  it("reports a colleague, and keeps a draft without a signature", async () => {
    await expect(
      save({ intent: "draft", signature_version: "", user_id: COLLEAGUE })
    ).rejects.toThrow("?done=draft");
    expect(writes.create).toHaveBeenCalledWith(
      expect.objectContaining({ as_draft: true, user_id: COLLEAGUE })
    );
  });

  it("answers with the draft for a form that stays open", async () => {
    const state = await save({ intent: "draft", stays: "yes" });
    expect(state).toEqual({
      draft: { id: FORM, updated_at: "t9" },
      message: "Saved as a draft. It is under My absentee reports.",
      status: "done",
    });
  });

  it("leaves the form once it is sent, also when it stays open for drafts", async () => {
    await expect(save({ stays: "yes" })).rejects.toThrow("?done=sent");
  });

  it("names the newest change when the draft is saved but not sent", async () => {
    holds();
    writes.submit.mockResolvedValue({ ok: false, reason: "unavailable" });
    expect(await change()).toMatchObject({
      draft: { id: FORM, updated_at: "t9" },
      status: "error",
    });
  });

  it("says that a change may be saved when no answer comes, and reads it again", async () => {
    holds();
    writes.update.mockImplementation(() => {
      holds({ updated_at: "t5" });
      return Promise.resolve(DOWN);
    });
    const state = await change();
    expect(state).toMatchObject({
      draft: { id: FORM, updated_at: "t5" },
      status: "error",
      unsure: true,
    });
    expect(state.message).toContain("may be saved or not");
    expect(state.message).toContain("was not sent");
    expect(writes.submit).not.toHaveBeenCalled();
    vi.mocked(findAbsence)
      .mockResolvedValueOnce({
        ok: true,
        value: {
          department_id: "met",
          id: FORM,
          status: "DRAFT",
          submitted_by_user_id: ME,
          updated_at: "t1",
        } as never,
      })
      .mockResolvedValue(DOWN);
    writes.update.mockResolvedValue(DOWN);
    const blind = await change({ intent: "draft" });
    expect(blind.unsure).toBe(true);
    expect(blind.draft).toBeUndefined();
    expect(blind.message).not.toContain("was not sent");
  });

  it("asks once before it writes over its own change that got no answer", async () => {
    holds({ updated_at: "t5" });
    const state = await change({ unsure: "yes" });
    expect(state.message).toContain("probably by your last try");
    expect(state.draft).toEqual({ id: FORM, updated_at: "t5" });
    expect(writes.update).not.toHaveBeenCalled();
    await expect(change({ shown_at: "t5", unsure: "yes" })).rejects.toThrow(
      "done=sent"
    );
    holds({ status: "SUBMITTED", updated_at: "t6" });
    const sent = await change({ unsure: "yes" });
    expect(sent.message).toContain("changed or sent");
    expect(sent.draft).toBeUndefined();
  });

  it("changes a returned one, keeps who replaces, and sends it", async () => {
    holds();
    await expect(change()).rejects.toThrow("?done=sent");
    expect(findAbsence).toHaveBeenCalledWith("tok-1", "org-1", FORM);
    expect(writes.update).toHaveBeenCalledWith(
      expect.objectContaining({
        as_draft: true,
        replacement_arranged: true,
        replacement_user_id: OTHER,
      })
    );
    expect(writes.submit).toHaveBeenCalledOnce();
    expect(writes.create).not.toHaveBeenCalled();
  });

  it.each([
    ["another day", { report_date: "2026-12-16" }, null],
    ["another person", { user_id: COLLEAGUE }, null],
    ["the same day", {}, "N"],
    [
      "a shift typed for it",
      { report_date: "2026-12-16", shift_checked: "yes" },
      "N",
    ],
    [
      "another shift",
      { expected_shift_code: "M", report_date: "2026-12-16" },
      "M",
    ],
  ])("does not carry the old shift along: %s", async (_name, values, code) => {
    holds({ expected_shift_code: "N", report_date: "2026-12-15" });
    await expect(
      change({ expected_shift_code: "N", ...values })
    ).rejects.toThrow("done=sent");
    expect(writes.update).toHaveBeenCalledWith(
      expect.objectContaining({ expected_shift_code: code })
    );
  });

  it("drops who replaces when it is about somebody else now", async () => {
    holds();
    await expect(change({ user_id: COLLEAGUE })).rejects.toThrow("done=sent");
    expect(writes.update.mock.calls[0]?.[0]).not.toHaveProperty(
      "replacement_user_id"
    );
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["changed since", { updated_at: "t2" }, "was changed or sent"],
    ["sent already", { status: "SUBMITTED" }, "was changed or sent"],
    ["of somebody else", { submitted_by_user_id: OTHER }, "was changed or"],
    ["of an earlier department", { department_id: "ops" }, "no longer work in"],
  ])("does not write over one %s", async (_name, overrides, message) => {
    holds(overrides);
    expect((await change()).message).toContain(message);
    expect(writes.update).not.toHaveBeenCalled();
  });

  it.each([
    [{ reason: "X" }, "Choose a reason"],
    [{ report_date: "2026-02-30" }, "real calendar day"],
    [{ end_time: "" }, "Enter both times"],
    [{ notes: "n".repeat(1001) }, "too long"],
    [{ user_id: "somebody" }, "who was absent"],
    [{ sign_consent: "" }, "Tick the box"],
    [{ signature_version: "" }, "Save your signature"],
    [{ org_slug: "other" }, "cannot file"],
  ])("refuses %o", async (values, message) => {
    expect((await save(values)).message).toContain(message);
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("says so when the employment or the saved one cannot be read", async () => {
    vi.mocked(findAbsence).mockResolvedValue(DOWN);
    expect((await change()).message).toContain("Try again");
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    expect((await save()).message).toContain("no department");
  });
});

describe("shift exchange", () => {
  const save = (values: Record<string, string> = {}) =>
    saveExchangeAction(
      IDLE,
      form({
        counterpart_user_id: COLLEAGUE,
        source_date: "2026-12-15",
        source_shift_code: "M",
        target_date: "2026-12-16",
        target_shift_code: "N",
        ...values,
      })
    );

  it("sends a new one", async () => {
    await expect(save()).rejects.toThrow(
      "to /gaa/forms/shift-exchange?done=sent"
    );
    expect(writes.create).toHaveBeenCalledWith({
      as_draft: false,
      co_approver_user_ids: [],
      counterpart_user_id: COLLEAGUE,
      department_id: "met",
      reason: null,
      signature_version: VERSION,
      source_date: "2026-12-15",
      source_shift_code: "M",
      swap_type: "TEMPORARY",
      target_date: "2026-12-16",
      target_shift_code: "N",
    });
  });

  it("changes only what the person asked for themselves", async () => {
    const saved = {
      counterpart_user_id: ME,
      department_id: "met",
      id: FORM,
      requesting_user_id: OTHER,
      status: "RETURNED",
      updated_at: "t1",
    };
    vi.mocked(findExchange).mockResolvedValue({
      ok: true,
      value: saved as never,
    });
    const values = { form_id: FORM, shown_at: "t1" };
    expect((await save(values)).message).toContain("was changed or sent");
    vi.mocked(findExchange).mockResolvedValue({
      ok: true,
      value: { ...saved, requesting_user_id: ME } as never,
    });
    await expect(save(values)).rejects.toThrow("done=sent");
    expect(exchangeWrites).toHaveBeenLastCalledWith("tok-1", FORM);
    expect(writes.update).toHaveBeenCalledOnce();
  });

  it.each([
    [{ counterpart_user_id: "" }, "Choose the colleague"],
    [{ counterpart_user_id: ME }, "not yourself"],
    [{ counterpart_user_id: OTHER }, "from your own department"],
    [{ target_date: "soon" }, "real calendar days"],
    [{ source_shift_code: "" }, "both shift codes"],
    [{ source_shift_code: "12345678901" }, "too long"],
    [{ sign_consent: "" }, "Tick the box"],
  ])("refuses %o", async (values, message) => {
    expect((await save(values)).message).toContain(message);
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("says so when the colleagues cannot be read", async () => {
    vi.mocked(loadCoApproverChoices).mockResolvedValue(DOWN);
    expect((await save()).message).toContain("Try again");
  });
});

describe("daily status report", () => {
  const save = (values: Record<string, string> = {}) =>
    saveStatusAction(
      IDLE,
      form({
        affected_operations: "No",
        affected_operations_explanation: "not needed",
        all_equipment_operational: "Yes",
        all_personnel_reported_on_time: "Yes",
        [`arrival_${COLLEAGUE}`]: "06:05",
        incident_reports_submitted: "Yes",
        report_date: "2026-12-15",
        shift_code: "M",
        [`status_${COLLEAGUE}`]: "PRESENT",
        [`status_${OTHER}`]: "PRESENT",
        ...values,
      })
    );
  const holds = (overrides: Record<string, unknown> = {}) =>
    vi.mocked(loadStatusReport).mockResolvedValue({
      ok: true,
      value: {
        entries: [
          {
            employee_name: "Cy",
            personnel_status: "PRESENT",
            user_id: OTHER,
          },
        ],
        report: {
          department_id: "met",
          id: FORM,
          report_date: "2026-12-15",
          shift_code: "AM",
          status: "DRAFT",
          submitted_by_user_id: ME,
          updated_at: "t1",
          weather_summary: "Fair",
          ...overrides,
        },
      } as never,
    });
  const change = (values: Record<string, string> = {}) =>
    save({ form_id: FORM, shown_at: "t1", ...values });
  const sentPeople = () => {
    const [body] = writes.update.mock.calls[0] ?? [];
    return (body as { entries: { user_id: string }[] }).entries.map(
      (entry) => entry.user_id
    );
  };

  beforeEach(() => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      ok: true,
      staffing: {
        entries: [
          {
            employee_name: "Bo",
            personnel_status: "UNCONFIRMED",
            user_id: COLLEAGUE,
          },
        ],
      } as never,
    });
  });

  it("sends exactly the people on the roster", async () => {
    await expect(save()).rejects.toThrow("to /gaa/forms/status?done=sent");
    expect(loadStatusStaffing).toHaveBeenCalledWith(
      "tok-1",
      "met",
      "2026-12-15",
      "M"
    );
    expect(writes.create).toHaveBeenCalledWith(
      expect.objectContaining({
        affected_operations: false,
        affected_operations_explanation: null,
        department_id: "met",
        entries: [
          {
            arrival_time: "06:05",
            departure_time: null,
            notes: null,
            personnel_status: "PRESENT",
            user_id: COLLEAGUE,
          },
        ],
      })
    );
  });

  it("keeps a draft with open questions and their explanations", async () => {
    await expect(
      save({
        affected_operations: "",
        affected_operations_explanation: "Power cut",
        intent: "draft",
      })
    ).rejects.toThrow("done=draft");
    expect(writes.create).toHaveBeenCalledWith(
      expect.objectContaining({
        affected_operations: null,
        affected_operations_explanation: "Power cut",
        as_draft: true,
      })
    );
  });

  it("keeps the saved people and the parts it does not ask", async () => {
    holds();
    await expect(change()).rejects.toThrow("done=sent");
    expect(writes.update).toHaveBeenCalledWith(
      expect.objectContaining({ weather_summary: "Fair" })
    );
    expect(sentPeople()).toEqual([COLLEAGUE, OTHER]);
  });

  it("takes off somebody who is not on this shift", async () => {
    holds();
    await expect(
      change({ [`status_${OTHER}`]: "NOT_ON_SHIFT" })
    ).rejects.toThrow("done=sent");
    expect(sentPeople()).toEqual([COLLEAGUE]);
  });

  it("carries neither people nor unseen parts to another day", async () => {
    holds({ report_date: "2026-12-14" });
    await expect(change()).rejects.toThrow("done=sent");
    expect(sentPeople()).toEqual([COLLEAGUE]);
    // Nor what the old day's report said about the weather, which the page does not show.
    expect(writes.update.mock.calls[0]?.[0]).not.toHaveProperty(
      "weather_summary"
    );
  });

  it.each([
    [{ report_date: "" }, "real calendar day"],
    [{ affected_operations: "" }, "Answer every question"],
    [{ all_equipment_operational: "No" }, "equipment issue"],
    [{ general_remarks: "r".repeat(2001) }, "too long"],
    [{ [`status_${COLLEAGUE}`]: "NOT_ON_SHIFT" }, "status for Bo"],
    [{ [`arrival_${COLLEAGUE}`]: "late" }, "times of Bo"],
    [{ [`notes_${COLLEAGUE}`]: "n".repeat(501) }, "note about Bo"],
    [{ sign_consent: "" }, "Tick the box"],
  ])("refuses %o", async (values, message) => {
    expect((await save(values)).message).toContain(message);
    expect(writes.create).not.toHaveBeenCalled();
  });

  it("passes on why the roster cannot be read", async () => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      message: "Not your department",
      ok: false,
      reason: "refused",
    });
    expect((await save()).message).toBe("Not your department");
    vi.mocked(loadStatusStaffing).mockResolvedValue(DOWN);
    expect((await save()).message).toContain("Try again");
  });
});

describe("deleting a draft", () => {
  const remove = (values: Record<string, string> = {}) =>
    deleteDraftAction(
      IDLE,
      form({ form_id: FORM, kind: "leave", sure: "on", ...values })
    );

  it.each([
    ["absentee", "forms/absentee"],
    ["leave", "me/leave"],
    ["shift-exchange", "forms/shift-exchange"],
    ["status", "forms/status"],
  ])("deletes %s and goes back to its list", async (kind, place) => {
    vi.mocked(deleteDraft).mockResolvedValue({ ok: true, value: null });
    await expect(remove({ kind })).rejects.toThrow(
      `to /gaa/${place}?done=deleted`
    );
    expect(deleteDraft).toHaveBeenCalledWith("tok-1", kind, FORM);
  });

  it.each([
    [{ sure: "" }, "Tick the box"],
    [{ kind: "employee" }, "Open the draft again"],
    [{ form_id: "../x" }, "Open the draft again"],
    [{ org_slug: "other" }, "cannot delete"],
  ])("refuses %o", async (values, message) => {
    expect((await remove(values)).message).toContain(message);
    expect(deleteDraft).not.toHaveBeenCalled();
  });

  it("says when it is not known whether it is gone", async () => {
    vi.mocked(deleteDraft).mockResolvedValue(DOWN);
    expect((await remove()).message).toContain("could not tell");
  });
});
