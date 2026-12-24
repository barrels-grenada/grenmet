import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadStatusStaffing, submitDailyStatus } from "@/lib/hr-daily-status";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { fileDailyStatusAction } from "./actions";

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
vi.mock("@/lib/hr-daily-status", () => ({
  loadStatusStaffing: vi.fn(),
  submitDailyStatus: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "SELF" as const };
const IDLE = { status: "idle" as const, message: "" };
const ADA = "33333333-3333-4333-8333-333333333333";
const BEN = "44444444-4444-4444-8444-444444444444";
const REQUEST_ID = "66666666-6666-4666-8666-666666666666";
const VERSION = "55555555-5555-4555-8555-555555555555";
const NO_DEPARTMENT_RE = /no department/u;
const TRY_AGAIN_RE = /Try again/u;
const VALID = {
  report_date: "2026-12-15",
  shift_code: "M",
  all_personnel_reported_on_time: "Yes",
  affected_operations: "No",
  all_equipment_operational: "Yes",
  incident_reports_submitted: "Yes",
  request_id: REQUEST_ID,
  signature_version: VERSION,
  sign_consent: "on",
};

function staffing(ids: string[]) {
  return {
    ok: true as const,
    staffing: {
      department_id: "dept-1",
      report_date: "2026-12-15",
      shift_code: "M",
      entries: ids.map((id) => ({ user_id: id })),
    } as never,
  };
}

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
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
    .mockResolvedValue({
      ok: true,
      employment: { department_id: "dept-1" } as never,
    });
  vi.mocked(loadStatusStaffing)
    .mockReset()
    .mockResolvedValue(staffing([ADA, BEN]));
  vi.mocked(submitDailyStatus).mockReset();
  vi.mocked(revalidatePath).mockClear();
});

describe("fileDailyStatusAction", () => {
  it("files in the person's own department with statuses only for people on the roster", async () => {
    vi.mocked(submitDailyStatus).mockResolvedValue({
      ok: true,
      details: {} as never,
    });
    const state = await fileDailyStatusAction(
      "gaa",
      IDLE,
      form({
        ...VALID,
        department_id: "someone-elses",
        [`status_${ADA}`]: "PRESENT",
        [`status_${BEN}`]: "LATE",
        "status_66666666-6666-4666-8666-666666666666": "PRESENT",
        general_remarks: "  Quiet  ",
      })
    );

    expect(state).toEqual({
      status: "done",
      message: "Your daily status report was sent and is waiting for approval.",
    });
    expect(loadStatusStaffing).toHaveBeenCalledWith(
      "tok-1",
      "dept-1",
      "2026-12-15",
      "M"
    );
    expect(submitDailyStatus).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({
        departmentId: "dept-1",
        entries: [
          { userId: ADA, personnelStatus: "PRESENT" },
          { userId: BEN, personnelStatus: "LATE" },
        ],
        generalRemarks: "Quiet",
        shiftCode: "M",
        requestId: REQUEST_ID,
        signatureVersion: VERSION,
      })
    );
    expect(revalidatePath).toHaveBeenCalledWith("/gaa/forms/status");
  });

  it("refuses a foreign organisation, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await fileDailyStatusAction("other", IDLE, form(VALID));
    expect(state.status).toBe("error");
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitDailyStatus).not.toHaveBeenCalled();
  });

  it("checks the shape, answers and signing before reading anything", async () => {
    const cases: Record<string, string>[] = [
      { ...VALID, report_date: "2026-02-30" },
      { ...VALID, shift_code: "X" },
      { ...VALID, all_equipment_operational: "" },
      { ...VALID, incident_reports_submitted: "No" },
      { ...VALID, general_remarks: "x".repeat(2001) },
      { ...VALID, signature_version: "" },
      { ...VALID, signature_version: "nope" },
      { ...VALID, sign_consent: "" },
    ];
    for (const values of cases) {
      const state = await fileDailyStatusAction("gaa", IDLE, form(values));
      expect(state.status).toBe("error");
    }
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitDailyStatus).not.toHaveBeenCalled();
  });

  it("refuses a status that is not one of the choices", async () => {
    const state = await fileDailyStatusAction(
      "gaa",
      IDLE,
      form({ ...VALID, [`status_${ADA}`]: "FLYING" })
    );
    expect(state.status).toBe("error");
    expect(submitDailyStatus).not.toHaveBeenCalled();
  });

  it("stops when the employment has no department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: true,
      employment: { department_id: null } as never,
    });
    const state = await fileDailyStatusAction("gaa", IDLE, form(VALID));
    expect(state.message).toMatch(NO_DEPARTMENT_RE);
    expect(submitDailyStatus).not.toHaveBeenCalled();
  });

  it("passes on the API's refusal of the roster read or the report", async () => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "No roster for that shift.",
    });
    expect(await fileDailyStatusAction("gaa", IDLE, form(VALID))).toMatchObject(
      {
        status: "error",
        message: "No roster for that shift.",
      }
    );
    vi.mocked(loadStatusStaffing).mockResolvedValue(staffing([ADA]));
    vi.mocked(submitDailyStatus).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Confirm each employee.",
    });
    expect(
      await fileDailyStatusAction(
        "gaa",
        IDLE,
        form({ ...VALID, [`status_${ADA}`]: "UNCONFIRMED" })
      )
    ).toMatchObject({ status: "error", message: "Confirm each employee." });
  });

  it("hands back every answer of a refused report, never the signature", async () => {
    const answers = {
      affected_operations: "Yes",
      affected_operations_explanation: "Late METAR",
      all_equipment_operational: "No",
      all_personnel_reported_on_time: "No",
      equipment_issue_reason: "Radar down",
      equipment_remedy_action: "Engineer called",
      general_remarks: "Quiet",
      incident_explanation: "Waiting",
      incident_reports_submitted: "No",
      personnel_explanation: "Traffic",
      [`status_${ADA}`]: "LATE",
    };
    const state = await fileDailyStatusAction(
      "gaa",
      IDLE,
      form({ ...VALID, ...answers, sign_consent: "" })
    );
    expect(state).toMatchObject({ status: "error" });
    expect(state.sent).toEqual({ ...answers, request_id: REQUEST_ID });
  });

  it("says to try again when the roster or report is unavailable", async () => {
    vi.mocked(loadStatusStaffing).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileDailyStatusAction("gaa", IDLE, form(VALID))).message
    ).toMatch(TRY_AGAIN_RE);
    vi.mocked(loadStatusStaffing).mockResolvedValue(staffing([]));
    vi.mocked(submitDailyStatus).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileDailyStatusAction("gaa", IDLE, form(VALID))).message
    ).toBe(NO_ANSWER);
  });
});
