import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadCoApproverChoices } from "@/lib/hr-co-approvers";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { submitShiftExchange } from "@/lib/hr-shift-exchange";
import { NO_ANSWER } from "@/lib/keep-on-loss";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { fileShiftExchangeAction } from "./actions";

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
vi.mock("@/lib/hr-co-approvers", () => ({ loadCoApproverChoices: vi.fn() }));
vi.mock("@/lib/hr-shift-exchange", () => ({ submitShiftExchange: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "SELF" as const };
const IDLE = { status: "idle" as const, message: "" };
const SELF = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
const STRANGER = "66666666-6666-4666-8666-666666666666";
const REQUEST_ID = "66666666-6666-4666-8666-666666666666";
const VERSION = "55555555-5555-4555-8555-555555555555";
const NO_DEPARTMENT_RE = /no department/u;
const NO_RECORD_RE = /no current employment record/u;
const TRY_AGAIN_RE = /Try again/u;
const VALID = {
  counterpart_user_id: COLLEAGUE,
  source_date: "2026-12-20",
  source_shift_code: "D",
  target_date: "2026-12-22",
  target_shift_code: "N",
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
  vi.mocked(loadCoApproverChoices)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      choices: [{ name: "Ana Colleague", userId: COLLEAGUE }],
    });
  vi.mocked(submitShiftExchange).mockReset();
  vi.mocked(revalidatePath).mockClear();
});

describe("fileShiftExchangeAction", () => {
  it("files in the person's own department, ignoring a form department or requester", async () => {
    vi.mocked(submitShiftExchange).mockResolvedValue({
      ok: true,
      request: {} as never,
    });
    const state = await fileShiftExchangeAction(
      "gaa",
      IDLE,
      form({
        ...VALID,
        department_id: "someone-elses",
        requesting_user_id: STRANGER,
        reason: "  Family event  ",
      })
    );

    expect(state.status).toBe("done");
    expect(loadMyEmployment).toHaveBeenCalledWith("tok-1", "org-1");
    expect(loadCoApproverChoices).toHaveBeenCalledWith("tok-1", "dept-1", SELF);
    expect(submitShiftExchange).toHaveBeenCalledWith("tok-1", {
      counterpartUserId: COLLEAGUE,
      departmentId: "dept-1",
      reason: "Family event",
      requestId: REQUEST_ID,
      signatureVersion: VERSION,
      sourceDate: "2026-12-20",
      sourceShiftCode: "D",
      targetDate: "2026-12-22",
      targetShiftCode: "N",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/gaa/forms/shift-exchange");
  });

  it("refuses an organisation that is not the person's own, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await fileShiftExchangeAction("other", IDLE, form(VALID));
    expect(state.status).toBe("error");
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitShiftExchange).not.toHaveBeenCalled();
  });

  it("checks colleague, type, days, codes, lengths and signing before reading anything", async () => {
    const cases: [Record<string, string>, string][] = [
      [
        { ...VALID, counterpart_user_id: "" },
        "Choose the colleague to swap with.",
      ],
      [
        { ...VALID, counterpart_user_id: SELF },
        "Choose a colleague, not yourself.",
      ],
      [
        { ...VALID, source_date: "" },
        "Enter both duty days as real calendar days.",
      ],
      [{ ...VALID, target_shift_code: "" }, "Enter both shift codes."],
      [
        { ...VALID, source_shift_code: "x".repeat(11) },
        "One of the answers is too long.",
      ],
      [
        { ...VALID, signature_version: "" },
        "Save your signature before you send a shift exchange.",
      ],
      [
        { ...VALID, sign_consent: "" },
        "Tick the box to sign this exchange with your saved signature.",
      ],
    ];
    for (const [values, message] of cases) {
      expect(
        await fileShiftExchangeAction("gaa", IDLE, form(values))
      ).toMatchObject({
        status: "error",
        message,
      });
    }
    expect(loadMyEmployment).not.toHaveBeenCalled();
    expect(submitShiftExchange).not.toHaveBeenCalled();
  });

  it("refuses a colleague who is not in the person's own department", async () => {
    const state = await fileShiftExchangeAction(
      "gaa",
      IDLE,
      form({ ...VALID, counterpart_user_id: STRANGER })
    );
    expect(state).toMatchObject({
      status: "error",
      message: "Choose a colleague from your own department.",
    });
    expect(submitShiftExchange).not.toHaveBeenCalled();
  });

  it("refuses without a department and says why when employment or colleagues fail", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment(null));
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toMatch(NO_DEPARTMENT_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toMatch(NO_RECORD_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toMatch(TRY_AGAIN_RE);
    vi.mocked(loadMyEmployment).mockResolvedValue(employment("dept-1"));
    vi.mocked(loadCoApproverChoices).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toMatch(TRY_AGAIN_RE);
    vi.mocked(loadCoApproverChoices).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toBe("You cannot file a shift exchange in this organisation.");
    expect(submitShiftExchange).not.toHaveBeenCalled();
  });

  it("shows the API's reason, words the other failures, and does not revalidate", async () => {
    vi.mocked(submitShiftExchange).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Your colleague does not work that shift",
    });
    expect(
      await fileShiftExchangeAction(
        "gaa",
        IDLE,
        form({ ...VALID, reason: "Family event" })
      )
    ).toMatchObject({
      status: "error",
      message: "Your colleague does not work that shift",
      sent: {
        request_id: REQUEST_ID,
        counterpart_user_id: COLLEAGUE,
        reason: "Family event",
        source_date: "2026-12-20",
        source_shift_code: "D",
        target_date: "2026-12-22",
        target_shift_code: "N",
      },
    });
    vi.mocked(submitShiftExchange).mockResolvedValue({
      ok: false,
      reason: "invalid",
    });
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toBe("Check the days, shifts and colleague.");
    vi.mocked(submitShiftExchange).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await fileShiftExchangeAction("gaa", IDLE, form(VALID))).message
    ).toBe(NO_ANSWER);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
