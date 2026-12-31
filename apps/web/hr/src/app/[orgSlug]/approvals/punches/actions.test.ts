import { redirect } from "next/navigation";
import { beforeEach, expect, it, vi } from "vitest";
import {
  approvePunch,
  loadWaitingPunches,
  rejectPunch,
} from "@/lib/hr-punch-approvals";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { decidePunchAction } from "./actions";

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
vi.mock("@/lib/hr-punch-approvals", () => ({
  approvePunch: vi.fn(),
  loadWaitingPunches: vi.fn(),
  rejectPunch: vi.fn(),
}));

const DONE = { ok: true as const, value: null };

function send(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return decidePunchAction("gaa", SETUP_FORM_IDLE, data);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadWaitingPunches).mockResolvedValue({
    ok: true,
    value: { elsewhere: 0, punches: [{ id: "p-1" }] as never },
  });
  vi.mocked(approvePunch).mockResolvedValue(DONE);
  vi.mocked(rejectPunch).mockResolvedValue(DONE);
});

it("approves a punch that waits here", async () => {
  await send({ decision: "APPROVE", punch_id: "p-1" });
  expect(approvePunch).toHaveBeenCalledWith("tok-1", "p-1");
  expect(redirect).toHaveBeenCalledWith(
    "/gaa/approvals/punches?done=punch-approved"
  );
});

it("rejects a punch only with a reason", async () => {
  const values = { decision: "REJECT", punch_id: "p-1" };
  expect((await send(values)).status).toBe("error");
  expect((await send({ ...values, reason: "x".repeat(501) })).status).toBe(
    "error"
  );
  expect(rejectPunch).not.toHaveBeenCalled();
  await send({ ...values, reason: " Wrong day " });
  expect(rejectPunch).toHaveBeenCalledWith("tok-1", "p-1", "Wrong day");
});

it("refuses a punch that is not on this organisation's list, and other words", async () => {
  expect((await send({ decision: "APPROVE", punch_id: "x" })).status).toBe(
    "error"
  );
  expect((await send({ decision: "MAYBE", punch_id: "p-1" })).status).toBe(
    "error"
  );
  expect(approvePunch).not.toHaveBeenCalled();
});

it("keeps the API's own words when it refuses", async () => {
  vi.mocked(approvePunch).mockResolvedValue({
    message: "You cannot review your own punch",
    ok: false,
    reason: "refused",
  });
  expect((await send({ decision: "APPROVE", punch_id: "p-1" })).message).toBe(
    "You cannot review your own punch"
  );
  expect(redirect).not.toHaveBeenCalled();
});
