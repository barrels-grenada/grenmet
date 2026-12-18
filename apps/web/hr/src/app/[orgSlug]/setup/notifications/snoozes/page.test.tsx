import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";
import { loadNotificationSnoozes } from "@/lib/hr-setup-snoozes";
import SetupSnoozesPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "staff@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-setup-notifications", () => ({
  loadNotificationSettings: vi.fn(),
}));
vi.mock("@/lib/hr-setup-snoozes", () => ({
  loadNotificationSnoozes: vi.fn(),
}));
vi.mock("./actions", () => ({
  createSnoozeAction: vi.fn(),
  endSnoozeAction: vi.fn(),
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const EVENT = {
  event_key: "leave.pending",
  label: "Leave waiting",
  snoozable: true,
} as never;
const URGENT = {
  event_key: "gms.warning_changed",
  label: "Warning issued",
  snoozable: false,
} as never;
const SNOOZE = {
  id: "44444444-4444-4444-8444-444444444444",
  event_key: "leave.pending",
  entity_type: null,
  entity_id: null,
  until: "2026-12-18T10:00:00Z",
  reason: "planned maintenance",
  created_at: "2026-12-17T10:00:00Z",
} as never;

function props(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations)
    .mockReset()
    .mockResolvedValue({ ok: true, organisations: [GAA] });
  vi.mocked(loadNotificationSettings)
    .mockReset()
    .mockResolvedValue({ ok: true, settings: [EVENT] });
  vi.mocked(loadNotificationSnoozes)
    .mockReset()
    .mockResolvedValue({ ok: true, snoozes: [SNOOZE] });
});

describe("snoozes (/<orgSlug>/setup/notifications/snoozes)", () => {
  it("lists active snoozes with an End snooze button and the add form", async () => {
    render(await SetupSnoozesPage(props("gaa")));
    expect(
      screen.getByText("planned maintenance", { exact: false })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "End snooze for Leave waiting" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Snooze" })).toBeTruthy();
  });

  it("offers no urgent notification to snooze", async () => {
    vi.mocked(loadNotificationSettings).mockResolvedValue({
      ok: true,
      settings: [URGENT, EVENT],
    });
    render(await SetupSnoozesPage(props("gaa")));
    const options = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toContain("Leave waiting");
    expect(options).not.toContain("Warning issued");
  });

  it("disables Snooze when every notification is urgent", async () => {
    vi.mocked(loadNotificationSettings).mockResolvedValue({
      ok: true,
      settings: [URGENT],
    });
    render(await SetupSnoozesPage(props("gaa")));
    expect(
      (screen.getByRole("button", { name: "Snooze" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("says so when there are none", async () => {
    vi.mocked(loadNotificationSnoozes).mockResolvedValue({
      ok: true,
      snoozes: [],
    });
    render(await SetupSnoozesPage(props("gaa")));
    expect(screen.getByText("No active snoozes.")).toBeTruthy();
  });

  it("shows an alert, never an empty list, when the read fails", async () => {
    vi.mocked(loadNotificationSnoozes).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await SetupSnoozesPage(props("gaa")));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText("No active snoozes.")).toBeNull();
  });

  it("reads nothing for a foreign slug", async () => {
    render(await SetupSnoozesPage(props("other")));
    expect(loadNotificationSnoozes).not.toHaveBeenCalled();
  });
});
