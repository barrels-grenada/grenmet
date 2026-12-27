import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";
import {
  createNotificationSnooze,
  endNotificationSnooze,
  loadNotificationSnoozes,
} from "@/lib/hr-setup-snoozes";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { createSnoozeAction, endSnoozeAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-setup-notifications", () => ({
  loadNotificationSettings: vi.fn(),
}));
vi.mock("@/lib/hr-setup-snoozes", () => ({
  createNotificationSnooze: vi.fn(),
  endNotificationSnooze: vi.fn(),
  loadNotificationSnoozes: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const SNOOZE_ID = "44444444-4444-4444-8444-444444444444";

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const FIELDS = {
  event_key: "leave.pending",
  hours: "4",
  reason: " planned maintenance ",
};

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(loadNotificationSettings)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      settings: [
        { event_key: "leave.pending", label: "Leave waiting", snoozable: true },
        {
          event_key: "gms.warning_changed",
          label: "Warning issued",
          snoozable: false,
        },
      ] as never,
    });
  vi.mocked(loadNotificationSnoozes)
    .mockReset()
    .mockResolvedValue({ ok: true, snoozes: [{ id: SNOOZE_ID }] as never });
  vi.mocked(createNotificationSnooze)
    .mockReset()
    .mockResolvedValue({ ok: true, value: {} as never });
  vi.mocked(endNotificationSnooze)
    .mockReset()
    .mockResolvedValue({ ok: true, value: true });
});

describe("createSnoozeAction", () => {
  it("snoozes for the chosen length, computed on the server", async () => {
    const before = Date.now();
    expect(await createSnoozeAction("gaa", IDLE, form(FIELDS))).toEqual({
      status: "done",
      message: "Leave waiting snoozed.",
    });
    const fields = vi.mocked(createNotificationSnooze).mock.calls[0]?.[2];
    expect(fields).toMatchObject({
      eventKey: "leave.pending",
      reason: "planned maintenance",
      entityType: null,
      entityId: null,
    });
    const hours = ((fields?.until.getTime() ?? 0) - before) / 3_600_000;
    expect(hours).toBeGreaterThan(3.99);
    expect(hours).toBeLessThan(4.1);
  });

  it("refuses a foreign slug, reading and writing nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect((await createSnoozeAction("other", IDLE, form(FIELDS))).status).toBe(
      "error"
    );
    expect(loadNotificationSettings).not.toHaveBeenCalled();
    expect(createNotificationSnooze).not.toHaveBeenCalled();
  });

  it("refuses an event that is not the organisation's own", async () => {
    const state = await createSnoozeAction(
      "gaa",
      IDLE,
      form({ ...FIELDS, event_key: "payroll.other" })
    );
    expect(state).toEqual({
      status: "error",
      message: "This notification is not in this organisation.",
    });
    expect(createNotificationSnooze).not.toHaveBeenCalled();
  });

  it("refuses an urgent event before calling the API", async () => {
    const state = await createSnoozeAction(
      "gaa",
      IDLE,
      form({ ...FIELDS, event_key: "gms.warning_changed" })
    );
    expect(state).toEqual({
      status: "error",
      message: "This notification is urgent and cannot be snoozed.",
    });
    expect(createNotificationSnooze).not.toHaveBeenCalled();
  });

  it("refuses a length outside the list before any read", async () => {
    const state = await createSnoozeAction(
      "gaa",
      IDLE,
      form({ ...FIELDS, hours: "99999" })
    );
    expect(state.message).toBe("Choose how long to snooze it.");
    expect(loadNotificationSettings).not.toHaveBeenCalled();
  });

  it("needs both item fields or neither", async () => {
    const state = await createSnoozeAction(
      "gaa",
      IDLE,
      form({ ...FIELDS, entity_type: "leave" })
    );
    expect(state.status).toBe("error");
    expect(createNotificationSnooze).not.toHaveBeenCalled();
    await createSnoozeAction(
      "gaa",
      IDLE,
      form({ ...FIELDS, entity_type: "leave", entity_id: "abc" })
    );
    expect(
      vi.mocked(createNotificationSnooze).mock.calls[0]?.[2]
    ).toMatchObject({ entityType: "leave", entityId: "abc" });
  });

  it("refuses an over-long reason", async () => {
    const state = await createSnoozeAction(
      "gaa",
      IDLE,
      form({ ...FIELDS, reason: "x".repeat(301) })
    );
    expect(state.message).toBe("One of the answers is too long.");
  });

  it("uses fixed wording when the API refuses, never its text", async () => {
    vi.mocked(createNotificationSnooze).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "secret detail from the API",
    });
    expect(await createSnoozeAction("gaa", IDLE, form(FIELDS))).toEqual({
      status: "error",
      message: "We could not snooze this notification. Try again.",
    });
  });

  it("says it could not check when the events cannot be read", async () => {
    vi.mocked(loadNotificationSettings).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect((await createSnoozeAction("gaa", IDLE, form(FIELDS))).message).toBe(
      "We could not check this just now. Try again."
    );
  });
});

describe("endSnoozeAction", () => {
  it("ends one of the organisation's own snoozes", async () => {
    expect(await endSnoozeAction("gaa", IDLE, form({ id: SNOOZE_ID }))).toEqual(
      { status: "done", message: "Snooze ended." }
    );
    expect(endNotificationSnooze).toHaveBeenCalledWith(
      "tok-1",
      "org-1",
      SNOOZE_ID
    );
  });

  it("refuses an id that is not in the organisation's list", async () => {
    const state = await endSnoozeAction("gaa", IDLE, form({ id: "other-id" }));
    expect(state.message).toBe("This snooze is not in this organisation.");
    expect(endNotificationSnooze).not.toHaveBeenCalled();
  });

  it("refuses a foreign slug", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect(
      (await endSnoozeAction("other", IDLE, form({ id: SNOOZE_ID }))).status
    ).toBe("error");
    expect(loadNotificationSnoozes).not.toHaveBeenCalled();
  });

  it("shows fixed wording when ending fails", async () => {
    vi.mocked(endNotificationSnooze).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await endSnoozeAction("gaa", IDLE, form({ id: SNOOZE_ID }))).message
    ).toBe("We could not end this snooze. Try again.");
  });
});
