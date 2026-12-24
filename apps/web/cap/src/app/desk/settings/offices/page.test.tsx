import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { staffGate } from "@/test/desk-gate.fixture";
import { deskSettings } from "@/test/desk-settings.fixture";

const gate = vi.hoisted(() => ({ requireDeskGate: vi.fn() }));
const api = vi.hoisted(() => ({ getSettings: vi.fn() }));
const settings = vi.hoisted(() => ({ saveCapSettings: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/api", () => api);
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/app/desk/settings/actions", () => settings);

import { saveOfficesToTell } from "./actions";
import OfficesPage from "./page";

beforeEach(() => {
  vi.clearAllMocks();
  gate.requireDeskGate.mockResolvedValue(staffGate());
});

describe("/desk/settings/offices", () => {
  it("shows no access, and reads nothing, without cap.settings.manage", async () => {
    gate.requireDeskGate.mockResolvedValue(
      staffGate({ settingsManage: false })
    );
    render(await OfficesPage());
    expect(
      screen.getByRole("heading", { name: "No access to the offices to tell" })
    ).toBeInTheDocument();
    expect(api.getSettings).not.toHaveBeenCalled();
  });

  it("shows the saved offices in the form", async () => {
    api.getSettings.mockResolvedValue(
      deskSettings({
        offices_to_tell: [{ channel: "phone", name: "Airport tower" }],
      })
    );
    render(await OfficesPage());
    expect(screen.getByLabelText("Office 1")).toHaveValue("Airport tower");
  });

  it("says the list could not be loaded instead of showing an empty one", async () => {
    api.getSettings.mockRejectedValue(new Error("down"));
    render(await OfficesPage());
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(screen.queryByText("No office is on the list.")).toBeNull();
  });

  it("sends only the offices, and never a missing list as nothing to change", async () => {
    settings.saveCapSettings.mockResolvedValue({
      data: deskSettings(),
      ok: true,
    });
    await saveOfficesToTell([], []);
    expect(settings.saveCapSettings).toHaveBeenLastCalledWith({
      offices_to_tell: [],
      offices_to_tell_before: [],
    });
    await saveOfficesToTell(undefined, undefined);
    expect(settings.saveCapSettings).toHaveBeenLastCalledWith({
      offices_to_tell: "missing",
      offices_to_tell_before: "missing",
    });
  });

  it("shows no form, which would look empty, when the API is older than the page", async () => {
    api.getSettings.mockResolvedValue(
      deskSettings({ offices_to_tell: undefined })
    );
    render(await OfficesPage());
    expect(screen.getByRole("status")).toHaveTextContent(
      "The warning service cannot keep this list yet."
    );
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("never says saved when an older API ignored the list", async () => {
    settings.saveCapSettings.mockResolvedValue({
      data: deskSettings({ offices_to_tell: undefined }),
      ok: true,
    });
    expect(await saveOfficesToTell([], [])).toMatchObject({
      error: { title: "The list could not be saved." },
      ok: false,
    });
  });

  it("speaks of the list, not of an alert, when someone else changed it", async () => {
    settings.saveCapSettings.mockResolvedValue({
      error: {
        items: ["The list was changed."],
        kind: "state",
        status: 409,
        title: "The alert is no longer in a state that allows this.",
      },
      ok: false,
    });
    expect(await saveOfficesToTell([], [])).toMatchObject({
      error: {
        items: ["The list was changed."],
        title: "The list could not be saved.",
      },
      ok: false,
    });
  });
});
