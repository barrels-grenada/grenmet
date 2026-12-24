import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { staffGate } from "@/test/desk-gate.fixture";
import { deskSettings } from "@/test/desk-settings.fixture";

const gate = vi.hoisted(() => ({ requireDeskGate: vi.fn() }));
const api = vi.hoisted(() => ({ getSettings: vi.fn() }));
const settings = vi.hoisted(() => ({ saveCapSettings: vi.fn() }));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/api", () => api);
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
    settings.saveCapSettings.mockResolvedValue({ data: {}, ok: true });
    await saveOfficesToTell([]);
    expect(settings.saveCapSettings).toHaveBeenLastCalledWith({
      offices_to_tell: [],
    });
    await saveOfficesToTell(undefined);
    expect(settings.saveCapSettings).toHaveBeenLastCalledWith({
      offices_to_tell: "missing",
    });
  });
});
