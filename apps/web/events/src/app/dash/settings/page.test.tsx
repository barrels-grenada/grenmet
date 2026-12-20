import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeOrganiser } from "@/test/factories";

const getManagedOrganiser = vi.fn();

vi.mock("@/data/events-api", () => ({
  getManagedOrganiser: () => getManagedOrganiser(),
}));
vi.mock("@/data/viewer", () => ({
  requireViewer: () => Promise.resolve({ name: "Ada Byron" }),
}));
vi.mock("@/data/event-choice", () => ({
  rememberedEvent: () => Promise.resolve(null),
}));
vi.mock("@/data/actions", () => ({
  saveOrganiserProfile: vi.fn(),
  saveOrganiserLogo: vi.fn(),
  startUpload: vi.fn(),
  finishUpload: vi.fn(),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/components/dash/no-organiser-access", () => ({
  NoOrganiserAccess: () => <p>No access</p>,
}));
vi.mock("@/components/dash/dash-shell", () => ({
  DashShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/dash/settings",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

import SettingsPage from "./page";

function workspace(verified = true) {
  return {
    organiser: makeOrganiser({
      name: "Fete Crew",
      slug: "fete-crew",
      verified,
      organisationId: "org_1",
      links: {
        website: "https://crew.gd/",
        email: null,
        phone: null,
        whatsapp: null,
        instagram: "crew.gd",
        facebook: null,
        tiktok: null,
      },
    }),
    organisers: [],
    listings: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Settings page", () => {
  it("shows the profile form, the logo and a link to the public page", async () => {
    getManagedOrganiser.mockResolvedValue(workspace());
    render(await SettingsPage());

    expect(screen.getByRole("heading", { name: "Settings" })).toBeVisible();
    expect(screen.getByLabelText("Organiser name")).toHaveValue("Fete Crew");
    expect(screen.getByLabelText("Instagram")).toHaveValue("crew.gd");
    expect(screen.getByRole("heading", { name: "Logo" })).toBeVisible();
    expect(
      screen.getByRole("link", { name: "View public page" })
    ).toHaveAttribute("href", "/o/fete-crew");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("drops unsaved edits when the organiser changes", async () => {
    getManagedOrganiser.mockResolvedValue(workspace());
    const { rerender } = render(await SettingsPage());
    const name = screen.getByLabelText("Organiser name");
    fireEvent.change(name, { target: { value: "Typed for Fete Crew" } });
    expect(name).toHaveValue("Typed for Fete Crew");

    const other = workspace();
    other.organiser = makeOrganiser({
      ...other.organiser,
      name: "Soca Nights",
      slug: "soca-nights",
    });
    getManagedOrganiser.mockResolvedValue(other);
    rerender(await SettingsPage());

    expect(screen.getByLabelText("Organiser name")).toHaveValue("Soca Nights");
  });

  it("explains why the form is locked before approval", async () => {
    getManagedOrganiser.mockResolvedValue(workspace(false));
    render(await SettingsPage());
    expect(screen.getByRole("note")).toHaveTextContent(
      "once Barrels approves Fete Crew"
    );
    expect(screen.getByRole("button", { name: "Save profile" })).toBeDisabled();
  });

  it("shows the no-access state without an organiser", async () => {
    getManagedOrganiser.mockResolvedValue(null);
    render(await SettingsPage());
    expect(screen.getByText("No access")).toBeVisible();
  });
});
