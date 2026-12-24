import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { submitAbsenteeReport } from "@/lib/hr-absentee-report";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { fileAbsenteeReportAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-absentee-report", () => ({ submitAbsenteeReport: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "SELF" as const };
const IDLE = { status: "idle" as const, message: "" };
const SELF = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "66666666-6666-4666-8666-666666666666";
const VERSION = "55555555-5555-4555-8555-555555555555";
const NO_DEPARTMENT_RE = /no department/u;
const NO_RECORD_RE = /no current employment record/u;
const TRY_AGAIN_RE = /Try again/u;
const VALID = {
  report_date: "2026-12-15",
  reason: "UNCERTIFIED_SICK",
  request_id: REQUEST_ID,
  signature_version: VERSION,
  sign_consent: "on",
};

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

function employment(departmentId: string | null) {
  return {
    ok: true as const,
    employment: {
      department_id: departmentId,
      department_name: "Forecasting",
    } as never,
  };
}

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(loadMyEmployment)
    .mockReset()
    .mockResolvedValue(employment("dept-1"));
  vi.mocked(submitAbsenteeReport).mockReset();
  vi.mocked(revalidatePath).mockClear();
});

describe("fileAbsenteeReportAction", () => {
  it("files for the session user in their own department, ignoring form values for either", async () => {
    vi.mocked(submitAbsenteeReport).mockResolvedValue({
      ok: true,
      report: {} as never,
    });
    const state = await fileAbsenteeReportAction(
      "gaa",
      IDLE,
      form({
        ...VALID,
        user_id: "someone-else",
        department_id: "someone-elses",
        notes: "  Flu  ",
        contact_attempted: "on",
        contact_method: "Phone",
      })
    );

    expect(state).toEqual({
      status: "done",
      message: "Your absentee report was sent and is waiting for approval.",
    });
    expect(loadMyEmployment).toHaveBeenCalledWith("tok-1", "org-1");
    expect(submitAbsenteeReport).toHaveBeenCalledWith("tok-1", {
      contactAttempted: true,
      contactMethod: "Phone",
      departmentId: "dept-1",
      endTime: "",
      expectedShiftCode: "",
      notes: "Flu",
      reason: "UNCERTIFIED_SICK",
      reportDate: "2026-12-15",
      requestId: REQUEST_ID,
      signatureVersion: VERSION,
      startTime: "",
      userId: SELF,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/gaa/forms/absentee");
  });

  it("refuses an organisation that is not the person's own, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await fileAbsenteeReportAction("other", IDLE, form(VALID));
    expect(state.status).toBe("error");
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitAbsenteeReport).not.toHaveBeenCalled();
  });

  it("checks the reason, date, times, lengths and signing before reading anything", async () => {
    const cases: [Record<string, string>, string][] = [
      [{ ...VALID, reason: "" }, "Choose a reason."],
      [{ ...VALID, reason: "BORED" }, "Choose a reason."],
      [
        { ...VALID, report_date: "" },
        "Enter the day of the absence as a real calendar day.",
      ],
      [
        { ...VALID, start_time: "16:00", end_time: "08:00" },
        "The end time must be after the start time.",
      ],
      [
        { ...VALID, notes: "x".repeat(1001) },
        "One of the answers is too long.",
      ],
      [
        { ...VALID, signature_version: "" },
        "Save your signature before you send an absentee report.",
      ],
      [
        { ...VALID, sign_consent: "" },
        "Tick the box to sign this report with your saved signature.",
      ],
      [
        { ...VALID, signature_version: "not-a-version" },
        "Tick the box to sign this report with your saved signature.",
      ],
    ];
    for (const [values, message] of cases) {
      expect(
        await fileAbsenteeReportAction("gaa", IDLE, form(values))
      ).toMatchObject({ status: "error", message });
    }
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitAbsenteeReport).not.toHaveBeenCalled();
  });

  it("refuses without a department, and says why when employment fails", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment(null));
    expect(
      (await fileAbsenteeReportAction("gaa", IDLE, form(VALID))).message
    ).toMatch(NO_DEPARTMENT_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    expect(
      (await fileAbsenteeReportAction("gaa", IDLE, form(VALID))).message
    ).toMatch(NO_RECORD_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileAbsenteeReportAction("gaa", IDLE, form(VALID))).message
    ).toMatch(TRY_AGAIN_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    expect(
      (await fileAbsenteeReportAction("gaa", IDLE, form(VALID))).message
    ).toBe("You cannot file an absentee report in this organisation.");
    expect(submitAbsenteeReport).not.toHaveBeenCalled();
  });

  it("shows the API's reason, words the other failures, and does not revalidate", async () => {
    vi.mocked(submitAbsenteeReport).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "A note is required for this reason",
    });
    expect(
      await fileAbsenteeReportAction(
        "gaa",
        IDLE,
        form({
          ...VALID,
          contact_attempted: "on",
          contact_method: "Phone",
          end_time: "12:00",
          expected_shift_code: "N",
          notes: "Flu",
          start_time: "08:00",
        })
      )
    ).toEqual({
      status: "error",
      message: "A note is required for this reason",
      // Never the signature: the person agrees to sign again.
      sent: {
        request_id: REQUEST_ID,
        contact_attempted: "on",
        contact_method: "Phone",
        end_time: "12:00",
        expected_shift_code: "N",
        notes: "Flu",
        reason: "UNCERTIFIED_SICK",
        report_date: "2026-12-15",
        start_time: "08:00",
      },
    });
    vi.mocked(submitAbsenteeReport).mockResolvedValue({
      ok: false,
      reason: "invalid",
    });
    expect(
      (await fileAbsenteeReportAction("gaa", IDLE, form(VALID))).message
    ).toBe("Check the date, times and reason.");
    vi.mocked(submitAbsenteeReport).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileAbsenteeReportAction("gaa", IDLE, form(VALID))).message
    ).toBe(NO_ANSWER);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
