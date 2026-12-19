import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeManagedEvent, makeOrganiser } from "@/test/factories";

const {
  getManagedOrganiser,
  getSettlementSummaries,
  rememberedEvent,
  overview,
  listVolunteerInvites,
} = vi.hoisted(() => ({
  listVolunteerInvites: vi.fn(),
  getManagedOrganiser: vi.fn(),
  getSettlementSummaries: vi.fn(),
  rememberedEvent: vi.fn(),
  overview: vi.fn(),
}));

vi.mock("@/data/events-api", () => ({
  getManagedOrganiser,
  getSettlementSummaries,
}));
vi.mock("@/data/event-choice", () => ({ rememberedEvent }));
vi.mock("@/data/volunteer-actions", () => ({ listVolunteerInvites }));
vi.mock("@/data/viewer", () => ({
  requireViewer: () => Promise.resolve({ name: "Ada Byron" }),
}));
vi.mock("@/components/dash/no-organiser-access", () => ({
  NoOrganiserAccess: () => <p>No access</p>,
}));
vi.mock("@/components/dash/organiser-verification-notice", () => ({
  OrganiserVerificationNotice: () => null,
}));
vi.mock("@/components/dash/organiser-overview", () => ({
  OrganiserOverview: (props: unknown) => {
    overview(props);
    return <p>overview</p>;
  },
}));

import DashOverviewPage from "./page";

const listing = makeManagedEvent({ id: "evt-1", title: "Harbour Fete" });

beforeEach(() => {
  vi.clearAllMocks();
  getManagedOrganiser.mockResolvedValue({
    organiser: makeOrganiser({ verified: true }),
    organisers: [],
    listings: [listing],
  });
  getSettlementSummaries.mockResolvedValue([]);
  rememberedEvent.mockResolvedValue({
    id: "evt-1",
    ticketed: false,
    title: "Harbour Fete",
  });
});

describe("Organiser overview page", () => {
  it("passes the viewer's name and the remembered event to the overview", async () => {
    render(await DashOverviewPage());
    expect(screen.getByText("overview")).toBeInTheDocument();
    expect(rememberedEvent).toHaveBeenCalledWith([listing]);
    expect(overview).toHaveBeenCalledWith(
      expect.objectContaining({
        viewerName: "Ada Byron",
        event: { id: "evt-1", ticketed: false, title: "Harbour Fete" },
      })
    );
  });

  it("hands the verification notice to the overview only for an unverified organiser", async () => {
    getManagedOrganiser.mockResolvedValue({
      organiser: makeOrganiser({ verified: false }),
      organisers: [],
      listings: [listing],
    });
    render(await DashOverviewPage());
    expect(overview).toHaveBeenCalledWith(
      expect.objectContaining({ notice: expect.anything() })
    );
    overview.mockClear();
    getManagedOrganiser.mockResolvedValue({
      organiser: makeOrganiser({ verified: true }),
      organisers: [],
      listings: [listing],
    });
    render(await DashOverviewPage());
    expect(overview).toHaveBeenCalledWith(
      expect.objectContaining({ notice: null })
    );
  });

  it("passes no event when nothing is remembered", async () => {
    rememberedEvent.mockResolvedValue(null);
    render(await DashOverviewPage());
    expect(overview).toHaveBeenCalledWith(
      expect.objectContaining({ event: null })
    );
  });

  describe("door team", () => {
    const soon = new Date(Date.now() + 5 * 86_400_000);
    const upcoming = (admission: "free" | "ticketed") =>
      makeManagedEvent({
        id: "evt-next",
        admission,
        startsAt: soon.toISOString(),
        endsAt: new Date(soon.getTime() + 3 * 3_600_000).toISOString(),
      });

    it("reads the next ticketed event's volunteer links and passes the counts", async () => {
      getManagedOrganiser.mockResolvedValue({
        organiser: makeOrganiser({ verified: true }),
        organisers: [],
        listings: [upcoming("ticketed")],
      });
      listVolunteerInvites.mockResolvedValue({
        ok: true,
        canInvite: true,
        invites: [
          { bound: true, revoked: false, openBy: soon.toISOString() },
          { bound: false, revoked: false, openBy: soon.toISOString() },
          { bound: true, revoked: true, openBy: soon.toISOString() },
        ],
      });
      render(await DashOverviewPage());
      expect(listVolunteerInvites).toHaveBeenCalledWith("evt-next");
      expect(overview).toHaveBeenCalledWith(
        expect.objectContaining({ door: { links: 2, paired: 1 } })
      );
    });

    it("passes no door team when the links cannot be read", async () => {
      getManagedOrganiser.mockResolvedValue({
        organiser: makeOrganiser({ verified: true }),
        organisers: [],
        listings: [upcoming("ticketed")],
      });
      listVolunteerInvites.mockResolvedValue({
        ok: false,
        error: "no",
        forbidden: true,
      });
      render(await DashOverviewPage());
      expect(overview).toHaveBeenCalledWith(
        expect.objectContaining({ door: null })
      );
    });

    it("does not look for volunteer links for a free event", async () => {
      getManagedOrganiser.mockResolvedValue({
        organiser: makeOrganiser({ verified: true }),
        organisers: [],
        listings: [upcoming("free")],
      });
      render(await DashOverviewPage());
      expect(listVolunteerInvites).not.toHaveBeenCalled();
    });
  });
});
