import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadNotificationSettings,
  saveNotificationSetting,
} from "@/lib/hr-setup-notifications";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { saveNotificationAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-setup-notifications", () => ({
  loadNotificationSettings: vi.fn(),
  saveNotificationSetting: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const SETTING = {
  event_key: "leave.pending",
  label: "Leave waiting",
  email_mutable: true,
  email_enabled: true,
  enabled: true,
  recipient_roles: ["HR_ADMIN"],
  default_roles: ["HR_ADMIN"],
  snoozable: true,
  params: { remind_after_days: 2, escalate_after_days: null },
} as never;

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const FIELDS = {
  enabled: "on",
  email: "on",
  roles: "HR_ADMIN, MANAGER",
  title: "Leave waiting",
  body: "Please look.",
  remind_after_days: "3",
  escalate_after_days: "9",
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
    .mockResolvedValue({ ok: true, settings: [SETTING] });
  vi.mocked(saveNotificationSetting)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: { label: "Leave waiting" } as never,
    });
});

describe("saveNotificationAction", () => {
  it("saves with only the timing settings the event already has", async () => {
    expect(
      await saveNotificationAction("gaa", "leave.pending", IDLE, form(FIELDS))
    ).toEqual({ status: "done", message: "Leave waiting saved." });
    expect(saveNotificationSetting).toHaveBeenCalledWith(
      "tok-1",
      "org-1",
      "leave.pending",
      expect.objectContaining({
        enabled: true,
        emailEnabled: true,
        params: { remind_after_days: 3 },
        recipientRoles: ["HR_ADMIN", "MANAGER"],
      })
    );
  });

  it("sends an empty list when the last role is cleared", async () => {
    await saveNotificationAction(
      "gaa",
      "leave.pending",
      IDLE,
      form({ ...FIELDS, roles: "" })
    );
    expect(saveNotificationSetting).toHaveBeenCalledWith(
      "tok-1",
      "org-1",
      "leave.pending",
      expect.objectContaining({ recipientRoles: [] })
    );
  });

  it("refuses a foreign slug, reading and saving nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect(
      (
        await saveNotificationAction(
          "other",
          "leave.pending",
          IDLE,
          form(FIELDS)
        )
      ).status
    ).toBe("error");
    expect(loadNotificationSettings).not.toHaveBeenCalled();
    expect(saveNotificationSetting).not.toHaveBeenCalled();
  });

  it("refuses an event key that is not in the organisation's list", async () => {
    const state = await saveNotificationAction(
      "gaa",
      "payroll.other",
      IDLE,
      form(FIELDS)
    );
    expect(state.message).toBe(
      "This notification is not in this organisation."
    );
    expect(saveNotificationSetting).not.toHaveBeenCalled();
  });

  it("is plain when the list is forbidden or cannot be read", async () => {
    vi.mocked(loadNotificationSettings).mockResolvedValueOnce({
      ok: false,
      reason: "not-admin",
    });
    expect(
      (await saveNotificationAction("gaa", "leave.pending", IDLE, form(FIELDS)))
        .message
    ).toContain("cannot change");
    vi.mocked(loadNotificationSettings).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveNotificationAction("gaa", "leave.pending", IDLE, form(FIELDS)))
        .message
    ).toContain("could not check");
    expect(saveNotificationSetting).not.toHaveBeenCalled();
  });

  it("shows the API's refusal and a failure", async () => {
    vi.mocked(saveNotificationSetting).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Insufficient permission",
    });
    expect(
      await saveNotificationAction("gaa", "leave.pending", IDLE, form(FIELDS))
    ).toEqual({ status: "error", message: "Insufficient permission" });
    vi.mocked(saveNotificationSetting).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveNotificationAction("gaa", "leave.pending", IDLE, form(FIELDS)))
        .message
    ).toContain("could not save this notification");
  });

  it("rejects timings that are not whole days from 1 to 365", async () => {
    for (const bad of ["0", "366", "1.5", "x", ""]) {
      const state = await saveNotificationAction(
        "gaa",
        "leave.pending",
        IDLE,
        form({ ...FIELDS, remind_after_days: bad })
      );
      expect(state.status).toBe("error");
    }
    expect(saveNotificationSetting).not.toHaveBeenCalled();
  });
});
