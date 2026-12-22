import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadNoticeTargets, sendNotice } from "@/lib/hr-notices";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { NOTICE_START } from "@/lib/notice-state";
import { noticeAction } from "./actions";

vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-notices", () => ({
  loadNoticeTargets: vi.fn(),
  sendNotice: vi.fn(),
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const TARGETS = {
  departments: [
    { id: "ops", name: "Operations", recipients: 12 },
    { id: "empty", name: "Empty", recipients: 0 },
  ],
  roles: [{ key: "staff", name: "Staff", recipients: 30 }],
};

function form(fields: Record<string, string>) {
  const data = new FormData();
  const all = {
    target: "department:ops",
    title: "Fire drill",
    message: "Meet at gate 2\r\nat 10:00",
    intent: "review",
    ...fields,
  };
  for (const [key, value] of Object.entries(all)) {
    data.set(key, value);
  }
  return data;
}

const run = (fields: Record<string, string> = {}) =>
  noticeAction("gaa", NOTICE_START, form(fields));

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadNoticeTargets).mockReset();
  vi.mocked(loadNoticeTargets).mockResolvedValue({
    ok: true,
    targets: TARGETS,
  });
  vi.mocked(sendNotice).mockReset();
  vi.mocked(sendNotice).mockResolvedValue({ ok: true, recipients: 12 });
});

describe("noticeAction", () => {
  it("asks for confirmation with the count and sends nothing", async () => {
    await expect(run()).resolves.toMatchObject({
      step: "confirm",
      recipients: 12,
      targetName: "Operations",
    });
    expect(sendNotice).not.toHaveBeenCalled();
  });

  it("sends the confirmed notice to the checked organisation", async () => {
    await expect(run({ intent: "send" })).resolves.toEqual({
      step: "sent",
      recipients: 12,
      targetName: "Operations",
    });
    expect(sendNotice).toHaveBeenCalledExactlyOnceWith("tok-1", GAA.id, {
      title: "Fire drill",
      message: "Meet at gate 2\nat 10:00",
      department_id: "ops",
    });
  });

  it("sends a role target as the role key", async () => {
    await run({ intent: "send", target: "role:staff" });
    expect(sendNotice).toHaveBeenCalledWith(
      "tok-1",
      GAA.id,
      expect.objectContaining({ role: "staff" })
    );
  });

  it.each(["department:foreign", "role:nobody", "nonsense"])(
    "refuses the forged target %s before any write",
    async (target) => {
      const state = await run({ intent: "send", target });
      expect(state).toMatchObject({ step: "write" });
      expect(sendNotice).not.toHaveBeenCalled();
    }
  );

  it("refuses an empty target list entry", async () => {
    const state = await run({ intent: "send", target: "department:empty" });
    expect(state).toMatchObject({
      step: "write",
      error: expect.stringContaining("Nobody would receive"),
    });
    expect(sendNotice).not.toHaveBeenCalled();
  });

  it("keeps the draft when something is missing or too long", async () => {
    await expect(run({ message: "  " })).resolves.toMatchObject({
      step: "write",
      draft: { title: "Fire drill" },
    });
    await expect(run({ title: "x".repeat(121) })).resolves.toMatchObject({
      step: "write",
      error: expect.stringContaining("120"),
    });
    expect(sendNotice).not.toHaveBeenCalled();
  });

  it("refuses a slug outside the person's organisations", async () => {
    const state = await noticeAction(
      "other",
      NOTICE_START,
      form({ intent: "send" })
    );
    expect(state).toMatchObject({ step: "write" });
    expect(loadNoticeTargets).not.toHaveBeenCalled();
    expect(sendNotice).not.toHaveBeenCalled();
  });

  it("refuses a person without the permission", async () => {
    vi.mocked(loadNoticeTargets).mockResolvedValue({
      ok: false,
      reason: "not-allowed",
    });
    await expect(run({ intent: "send" })).resolves.toMatchObject({
      step: "write",
      error: expect.stringContaining("cannot send notices"),
    });
    expect(sendNotice).not.toHaveBeenCalled();
  });

  it("sends nothing when the recipients cannot be checked", async () => {
    vi.mocked(loadNoticeTargets).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    await expect(run({ intent: "send" })).resolves.toMatchObject({
      step: "write",
      error: expect.stringContaining("Nothing was sent"),
    });
    expect(sendNotice).not.toHaveBeenCalled();
  });

  it.each([
    [1800, "in 30 minutes"],
    [20, "in 1 minute."],
    [undefined, "Try again later"],
  ])("says how long to wait at the limit (%s)", async (retryAfter, words) => {
    vi.mocked(sendNotice).mockResolvedValue({
      ok: false,
      reason: "limit",
      retryAfter,
    });
    await expect(run({ intent: "send" })).resolves.toMatchObject({
      step: "write",
      draft: { title: "Fire drill" },
      error: expect.stringContaining(words),
    });
  });

  it("shows the API's reason for a refusal", async () => {
    vi.mocked(sendNotice).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Unknown department",
    });
    await expect(run({ intent: "send" })).resolves.toMatchObject({
      error: "Unknown department. Nothing was sent.",
    });
  });

  it("does not claim nothing was sent after a server error", async () => {
    vi.mocked(sendNotice).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await run({ intent: "send" });
    expect(state).toMatchObject({
      step: "write",
      draft: { title: "Fire drill" },
      error: expect.stringContaining("could not confirm"),
    });
  });

  it("goes back to editing and starts afresh without any call", async () => {
    await expect(run({ intent: "edit" })).resolves.toMatchObject({
      step: "write",
      error: "",
      draft: { title: "Fire drill" },
    });
    await expect(run({ intent: "new" })).resolves.toEqual(NOTICE_START);
    expect(loadNoticeTargets).not.toHaveBeenCalled();
  });
});
