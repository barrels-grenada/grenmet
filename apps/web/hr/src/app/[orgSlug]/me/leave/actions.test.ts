import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  resubmitLeaveRequest,
  submitLeaveRequest,
} from "@/lib/hr-leave-request";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyLeaveRequests } from "@/lib/hr-my-leave";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { requestLeaveAction } from "./actions";

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/lib/hr-leave-request", () => ({
  resubmitLeaveRequest: vi.fn(),
  submitLeaveRequest: vi.fn(),
}));
vi.mock("@/lib/hr-my-leave", () => ({ loadMyLeaveRequests: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "SELF" as const };
const NO_DEPARTMENT_RE = /no department/u;
const NO_CURRENT_EMPLOYMENT_RECORD_RE = /no current employment record/u;
const TRY_AGAIN_RE = /Try again/u;
const NO_WORKING_DAYS_RE = /no working days/u;

const IDLE = { status: "idle" as const, message: "" };
const SELF = "22222222-2222-4222-8222-222222222222";
const VERSION = "55555555-5555-4555-8555-555555555555";
const COLLEAGUE = "66666666-6666-4666-8666-666666666666";
const OTHER = "77777777-7777-4777-8777-777777777777";
const VALID = {
  leave_type: "VACATION",
  start_date: "2026-12-21",
  end_date: "2026-12-24",
  signature_version: VERSION,
  sign_consent: "on",
};

function form(values: Record<string, string>, coApprovers: string[] = []) {
  const data = new FormData();
  data.set("page_account", "22222222-2222-4222-8222-222222222222");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  for (const id of coApprovers) {
    data.append("co_approver_user_ids", id);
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
  vi.mocked(submitLeaveRequest).mockReset();
  vi.mocked(revalidatePath).mockClear();
});

describe("requestLeaveAction", () => {
  it("sends the request in the person's own department, ignoring any department in the form", async () => {
    vi.mocked(submitLeaveRequest).mockResolvedValue({
      ok: true,
      request: {} as never,
    });
    const state = await requestLeaveAction(
      "gaa",
      IDLE,
      form({
        ...VALID,
        department_id: "someone-elses",
        days_requested: "",
        note: "  Family trip  ",
      })
    );

    expect(state).toEqual({
      status: "done",
      message: "Your leave request was sent and is waiting for approval.",
    });
    expect(loadMyEmployment).toHaveBeenCalledWith("tok-1", "org-1");
    expect(submitLeaveRequest).toHaveBeenCalledWith("tok-1", {
      coApproverUserIds: [],
      daysRequested: null,
      departmentId: "dept-1",
      endDate: "2026-12-24",
      leaveType: "VACATION",
      note: "Family trip",
      signatureVersion: VERSION,
      startDate: "2026-12-21",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/gaa/me/leave");
  });

  it("refuses an organisation that is not the person's own, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await requestLeaveAction("other", IDLE, form(VALID));
    expect(state.status).toBe("error");
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitLeaveRequest).not.toHaveBeenCalled();
  });

  it("says the person cannot request leave when the employment read is refused (403)", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    const state = await requestLeaveAction("gaa", IDLE, form(VALID));
    expect(state).toEqual({
      status: "error",
      message: "You cannot request leave in this organisation.",
    });
    expect(submitLeaveRequest).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("checks the leave type, dates and days before reading anything", async () => {
    const cases: [Record<string, string>, string][] = [
      [{ ...VALID, leave_type: "" }, "Choose a leave type."],
      [{ ...VALID, leave_type: "HOLIDAY" }, "Choose a leave type."],
      [
        { ...VALID, leave_type: "PROFESSIONAL_APPOINTMENT" },
        "Choose a leave type.",
      ],
      [
        { ...VALID, end_date: "2026-12-20" },
        "The last day must be on or after the first day.",
      ],
      [
        { ...VALID, start_date: "" },
        "Enter the first and last day of your leave.",
      ],
      [
        { ...VALID, days_requested: "0" },
        "Enter the days as a whole or half number, or leave it blank.",
      ],
      [
        { ...VALID, note: "x".repeat(1001) },
        "Keep the note under 1000 characters.",
      ],
    ];
    for (const [values, message] of cases) {
      expect(await requestLeaveAction("gaa", IDLE, form(values))).toEqual({
        status: "error",
        message,
      });
    }
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitLeaveRequest).not.toHaveBeenCalled();
  });

  it("refuses when the employment record has no department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment(null));
    const state = await requestLeaveAction("gaa", IDLE, form(VALID));
    expect(state.message).toMatch(NO_DEPARTMENT_RE);
    expect(submitLeaveRequest).not.toHaveBeenCalled();
  });

  it("says why when the employment read fails or finds no record", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    expect(
      (await requestLeaveAction("gaa", IDLE, form(VALID))).message
    ).toMatch(NO_CURRENT_EMPLOYMENT_RECORD_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await requestLeaveAction("gaa", IDLE, form(VALID))).message
    ).toMatch(TRY_AGAIN_RE);
    expect(submitLeaveRequest).not.toHaveBeenCalled();
  });

  it("shows the API's reason when it refuses, and does not revalidate", async () => {
    vi.mocked(submitLeaveRequest).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "An administrator must verify the opening balance first",
    });
    expect(await requestLeaveAction("gaa", IDLE, form(VALID))).toEqual({
      status: "error",
      message: "An administrator must verify the opening balance first",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("words the other failures plainly", async () => {
    vi.mocked(submitLeaveRequest).mockResolvedValue({
      ok: false,
      reason: "no-working-days",
    });
    expect(
      (await requestLeaveAction("gaa", IDLE, form(VALID))).message
    ).toMatch(NO_WORKING_DAYS_RE);
    vi.mocked(submitLeaveRequest).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await requestLeaveAction("gaa", IDLE, form(VALID))).message
    ).toMatch(TRY_AGAIN_RE);
  });

  it("sends the signature version and the co-approvers once each", async () => {
    vi.mocked(submitLeaveRequest).mockResolvedValue({
      ok: true,
      request: {} as never,
    });
    await requestLeaveAction(
      "gaa",
      IDLE,
      form(VALID, [COLLEAGUE, OTHER, COLLEAGUE])
    );
    expect(submitLeaveRequest).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({
        coApproverUserIds: [COLLEAGUE, OTHER],
        signatureVersion: VERSION,
      })
    );
  });

  it("refuses without a signature, without consent, or with bad co-approvers, sending nothing", async () => {
    const cases: [Record<string, string>, string[], string][] = [
      [
        { ...VALID, signature_version: "" },
        [],
        "Save your signature before you send a leave request.",
      ],
      [
        { ...VALID, sign_consent: "" },
        [],
        "Tick the box to sign this request with your saved signature.",
      ],
      [
        { ...VALID, signature_version: "not-a-version" },
        [],
        "Tick the box to sign this request with your saved signature.",
      ],
      [VALID, ["someone"], "Choose co-approvers from the list."],
      [VALID, [SELF], "You cannot co-approve your own request."],
      [
        VALID,
        Array.from(
          { length: 11 },
          (_, index) =>
            `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`
        ),
        "Choose at most 10 co-approvers.",
      ],
    ];
    for (const [values, coApprovers, message] of cases) {
      expect(
        await requestLeaveAction("gaa", IDLE, form(values, coApprovers))
      ).toEqual({ status: "error", message });
    }
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitLeaveRequest).not.toHaveBeenCalled();
  });
});

describe("requestLeaveAction for a returned request", () => {
  const RETURNED = {
    id: "req-1",
    leave_type: "PROFESSIONAL_APPOINTMENT",
    status: "RETURNED",
    updated_at: "2026-12-10T10:00:00Z",
  };
  const change = (values: Record<string, string> = {}) =>
    requestLeaveAction(
      "gaa",
      IDLE,
      form({
        ...VALID,
        request_id: "req-1",
        shown_at: RETURNED.updated_at,
        ...values,
      })
    );
  const mine = (request: object) =>
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      list: { count: 1, data: [request] } as never,
      ok: true,
    });

  beforeEach(() => {
    vi.mocked(resubmitLeaveRequest)
      .mockReset()
      .mockResolvedValue({ ok: true, request: {} as never });
    mine(RETURNED);
  });

  it("changes and sends the person's own request, and makes no new one", async () => {
    await expect(change()).rejects.toThrow("redirect:/gaa/me/leave?sent=1");
    expect(resubmitLeaveRequest).toHaveBeenCalledWith(
      "tok-1",
      RETURNED,
      expect.objectContaining({ departmentId: "dept-1", endDate: "2026-12-24" })
    );
    expect(submitLeaveRequest).not.toHaveBeenCalled();
    // A kind this form does not offer may stay what it was.
    await expect(
      change({ leave_type: "PROFESSIONAL_APPOINTMENT" })
    ).rejects.toThrow("redirect:");
  });

  it("refuses somebody else's, one that was sent and an old tab", async () => {
    const refusals = [
      change({ request_id: "someone-elses" }),
      change({ shown_at: "2026-12-09T10:00:00Z" }),
    ];
    for (const answer of await Promise.all(refusals)) {
      expect(answer.status).toBe("error");
    }
    mine({ ...RETURNED, status: "SUBMITTED" });
    expect((await change()).status).toBe("error");
    vi.mocked(loadMyLeaveRequests).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect((await change()).message).toMatch(TRY_AGAIN_RE);
    expect(resubmitLeaveRequest).not.toHaveBeenCalled();
    expect(submitLeaveRequest).not.toHaveBeenCalled();
  });
});
