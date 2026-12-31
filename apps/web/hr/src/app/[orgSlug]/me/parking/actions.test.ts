import { beforeEach, expect, it, vi } from "vitest";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import {
  createParking,
  findParking,
  submitParking,
  updateParking,
} from "@/lib/hr-parking";
import type { ParkingFormState } from "@/lib/parking-shared";
import { saveParkingAction } from "./actions";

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
vi.mock("@/lib/hr-parking", () => ({
  createParking: vi.fn(),
  findParking: vi.fn(),
  submitParking: vi.fn(),
  updateParking: vi.fn(),
}));

const ME = "22222222-2222-4222-8222-222222222222";
const COLLEAGUE = "33333333-3333-4333-8333-333333333333";
const PERMIT = "44444444-4444-4444-8444-444444444444";
const VERSION = "55555555-5555-4555-8555-555555555555";
const SAVED = {
  ok: true,
  value: { id: PERMIT, updated_at: "t9" } as never,
} as const;
const DOWN = { ok: false, reason: "unavailable" } as const;

function save(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    action: "NEW_PERMIT",
    co_approver_user_ids: COLLEAGUE,
    company: "GAA",
    insurance_expiry: "2027-06-01",
    insurance_issue: "2026-06-01",
    intent: "send",
    org_slug: "gaa",
    other: "",
    page_account: ME,
    permit_id: "",
    phone: "4735550100",
    registration: " PA 1 ",
    shown_at: "",
    sign_consent: "on",
    signature_version: VERSION,
    ...values,
  })) {
    data.set(key, value);
  }
  return saveParkingAction({ message: "", status: "idle" }, data);
}

const change = (
  values: Record<string, string> = {}
): Promise<ParkingFormState> =>
  save({ permit_id: PERMIT, shown_at: "t1", ...values });

function holds(overrides: Record<string, unknown> = {}) {
  vi.mocked(findParking).mockResolvedValue({
    ok: true,
    value: {
      department_id: "met",
      fee_amount: "25.00",
      id: PERMIT,
      status: "RETURNED",
      submitted_by_user_id: ME,
      updated_at: "t1",
      user_id: ME,
      ...overrides,
    } as never,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadMyEmployment).mockResolvedValue({
    employment: { department_id: "met" } as never,
    ok: true,
  });
  holds();
  for (const write of [createParking, submitParking, updateParking]) {
    vi.mocked(write).mockResolvedValue(SAVED);
  }
});

it("signs and sends a new application in one call", async () => {
  await expect(save()).rejects.toThrow("to /gaa/me/parking?done=sent");
  expect(createParking).toHaveBeenCalledWith("tok-1", {
    action_other_detail: null,
    action_requested: "NEW_PERMIT",
    as_draft: false,
    co_approver_user_ids: [COLLEAGUE],
    company_name: "GAA",
    department_id: "met",
    phone: "4735550100",
    signature_version: VERSION,
    user_id: ME,
    vehicle_insurance_expiry_date: "2027-06-01",
    vehicle_insurance_issue_date: "2026-06-01",
    vehicle_registration_no: "PA 1",
  });
  expect(submitParking).not.toHaveBeenCalled();
});

it("answers with the draft for a form that stays open", async () => {
  expect(await save({ intent: "draft", stays: "yes" })).toMatchObject({
    draft: { id: PERMIT, updated_at: "t9" },
    status: "done",
  });
});

it("keeps a draft without a signature", async () => {
  await expect(
    save({ intent: "draft", sign_consent: "", signature_version: "" })
  ).rejects.toThrow("to /gaa/me/parking?done=draft");
  const [, body] = vi.mocked(createParking).mock.calls[0] ?? [];
  expect(body).toMatchObject({ as_draft: true });
  expect(body).not.toHaveProperty("signature_version");
});

it("changes a returned application, keeps its fee, and sends it", async () => {
  await expect(change()).rejects.toThrow("done=sent");
  expect(updateParking).toHaveBeenCalledWith(
    "tok-1",
    PERMIT,
    expect.objectContaining({ as_draft: true, fee_amount: "25.00" })
  );
  expect(submitParking).toHaveBeenCalledWith("tok-1", PERMIT, {
    co_approver_user_ids: [COLLEAGUE],
    signature_version: VERSION,
  });
  expect(createParking).not.toHaveBeenCalled();
});

it("saves a change without sending it", async () => {
  await expect(change({ intent: "draft" })).rejects.toThrow("done=draft");
  expect(updateParking).toHaveBeenCalledOnce();
  expect(submitParking).not.toHaveBeenCalled();
});

it.each<[string, Record<string, unknown>]>([
  ["changed since", { updated_at: "t2" }],
  ["sent already", { status: "SUBMITTED" }],
  ["of another person", { user_id: COLLEAGUE }],
  ["of another department", { department_id: "ops" }],
])("does not write over an application %s", async (_name, overrides) => {
  holds(overrides);
  expect((await change()).message).toContain("was changed or sent");
  expect(updateParking).not.toHaveBeenCalled();
});

it.each([
  [{ registration: " " }, "registration number"],
  [{ action: "X" }, "Choose what"],
  [{ action: "OTHER" }, "you chose Other"],
  [{ insurance_expiry: "2026-05-01" }, "expires before"],
  [{ insurance_issue: "2026-02-31" }, "Check the insurance dates"],
  [{ phone: "1".repeat(31) }, "too long"],
  [{ sign_consent: "" }, "Tick the box"],
  [{ signature_version: "" }, "Save your signature"],
  [{ co_approver_user_ids: ME }, "co-approve your own"],
  [{ org_slug: "other" }, "cannot apply"],
])("refuses %o and keeps what was typed", async (values, message) => {
  const state = await save({ company: "Kept", ...values });
  expect(state).toMatchObject({ status: "error", values: { company: "Kept" } });
  expect(state.message).toContain(message);
  expect(createParking).not.toHaveBeenCalled();
});

it("lets a draft of Other wait for its details", async () => {
  await expect(save({ action: "OTHER", intent: "draft" })).rejects.toThrow(
    "done=draft"
  );
});

it("says what is saved when something fails on the way", async () => {
  vi.mocked(createParking).mockResolvedValue(DOWN);
  expect((await save()).message).toContain("could not tell");
  vi.mocked(submitParking).mockResolvedValue({
    message: "No approver is set.",
    ok: false,
    reason: "refused",
  });
  expect((await change()).message).toBe(
    "Your changes are saved, but the application was not sent. No approver is set."
  );
  vi.mocked(submitParking).mockResolvedValue(DOWN);
  expect((await change()).message).toContain("could not tell whether");
  vi.mocked(findParking).mockResolvedValue(DOWN);
  expect((await change()).message).toContain("Try again");
});

it("goes on from what is saved when a change gets no answer", async () => {
  vi.mocked(updateParking).mockImplementation(() => {
    holds({ updated_at: "t5" });
    return Promise.resolve(DOWN);
  });
  expect(await change({ company: "Kept" })).toMatchObject({
    draft: { id: PERMIT, updated_at: "t5" },
    status: "error",
    unsure: true,
    values: { company: "Kept" },
  });
  expect(await change({ unsure: "yes" })).toMatchObject({
    draft: { id: PERMIT, updated_at: "t5" },
    status: "error",
  });
  expect(updateParking).toHaveBeenCalledOnce();
});

it("needs a department", async () => {
  vi.mocked(loadMyEmployment).mockResolvedValue({
    ok: false,
    reason: "not-employed",
  });
  expect((await save()).message).toContain("no department");
  vi.mocked(loadMyEmployment).mockResolvedValue(DOWN);
  expect((await save()).message).toContain("Try again");
});
