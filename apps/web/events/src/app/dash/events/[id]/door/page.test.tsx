import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeManagedEvent, makeOrganiser } from "@/test/factories";

const { getManagedOrganiser, getDoorManifest, shell, canScanDoors } =
  vi.hoisted(() => ({
    canScanDoors: vi.fn(),
    getManagedOrganiser: vi.fn(),
    getDoorManifest: vi.fn(),
    shell: vi.fn(),
  }));

const EVENT_ID = "evt-1";
const listing = makeManagedEvent({
  admission: "ticketed",
  id: EVENT_ID,
  title: "Harbour Fete",
});

vi.mock("@/data/events-api", () => ({ getManagedOrganiser, getDoorManifest }));
vi.mock("@/data/scan-access", () => ({ canScanDoors }));
vi.mock("@/data/viewer", () => ({
  requireViewer: () => Promise.resolve({ name: "Ada Byron" }),
}));
vi.mock("@/components/dash/no-organiser-access", () => ({
  NoOrganiserAccess: () => <p>No access</p>,
}));
vi.mock("@/components/dash/door-console", () => ({
  DoorConsole: () => <p>Door console</p>,
}));
vi.mock("@/components/dash/open-scan", () => ({
  OpenScan: () => <p>Open Scan control</p>,
}));
vi.mock("@/components/dash/volunteer-invites", () => ({
  VolunteerInvites: () => <p>Volunteer links control</p>,
}));
vi.mock("@/components/dash/dash-shell", () => ({
  DashShell: (props: { children: ReactNode }) => {
    shell(props);
    return <div>{props.children}</div>;
  },
}));

import DoorPage from "./page";

function show() {
  return DoorPage({ params: Promise.resolve({ id: EVENT_ID }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  canScanDoors.mockResolvedValue(true);
  getManagedOrganiser.mockResolvedValue({
    organiser: makeOrganiser(),
    organisers: [],
    listings: [listing],
  });
  getDoorManifest.mockResolvedValue({
    id: EVENT_ID,
    title: "Harbour Fete",
    startsAt: "2999-12-27T00:30:00Z",
  });
});

describe("Door page", () => {
  it("marks Door & box office as the current section and passes the event", async () => {
    render(await show());
    expect(screen.getByRole("heading", { name: "Door" })).toBeInTheDocument();
    expect(screen.getByText("Open Scan control")).toBeInTheDocument();
    expect(screen.getByText("Volunteer links control")).toBeInTheDocument();
    expect(shell).toHaveBeenCalledWith(
      expect.objectContaining({
        active: "door",
        viewerName: "Ada Byron",
        event: { id: EVENT_ID, ticketed: true, title: "Harbour Fete" },
      })
    );
  });

  it("hides Open Scan up front when the member lacks the door-scanning key", async () => {
    canScanDoors.mockResolvedValue(false);
    render(await show());
    expect(screen.queryByText("Open Scan control")).toBeNull();
    expect(screen.queryByText("Volunteer links control")).toBeNull();
    expect(screen.getByRole("heading", { name: "Door" })).toBeInTheDocument();
  });

  it("keeps Open Scan when the permission could not be read", async () => {
    canScanDoors.mockResolvedValue(null);
    render(await show());
    expect(screen.getByText("Open Scan control")).toBeInTheDocument();
  });
});
