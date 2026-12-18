import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyParking } from "@/lib/hr-my-parking";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import MyParkingPage from "./page";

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
vi.mock("@/lib/hr-my-parking", () => ({
  loadMyParking: vi.fn(),
  PARKING_PAGE_SIZE: 20,
}));
vi.mock("@/lib/parking-expiry", async (original) => ({
  ...(await original<typeof import("@/lib/parking-expiry")>()),
  grenadaToday: () => "2026-12-17",
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

function permit(overrides: Record<string, unknown>) {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    vehicle_registration_no: "PA 1234",
    status: "APPROVED",
    vehicle_insurance_expiry_date: "2026-12-01",
    decal_number: "D-77",
    valid_to: "2027-06-30",
    issued_at: "2026-07-01T10:00:00Z",
    ...overrides,
  };
}

function props(orgSlug: string, page?: string) {
  return {
    params: Promise.resolve({ orgSlug }),
    searchParams: Promise.resolve({ page }),
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockReset();
  vi.mocked(loadMyParking).mockReset();
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
});

describe("my parking (/<orgSlug>/me/parking)", () => {
  it("lists applications with expiry in words", async () => {
    vi.mocked(loadMyParking).mockResolvedValue({
      ok: true,
      list: {
        count: 2,
        page: 1,
        size: 20,
        data: [
          permit({}),
          permit({
            id: "x",
            vehicle_registration_no: "PB 9",
            status: "DRAFT",
            issued_at: null,
            decal_number: null,
            valid_to: null,
            vehicle_insurance_expiry_date: null,
          }),
        ],
      } as never,
    });
    render(await MyParkingPage(props("gaa")));
    expect(loadMyParking).toHaveBeenCalledWith("tok-1", 1);
    const rows = within(
      screen.getByRole("list", { name: "Parking applications" })
    ).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("PA 1234");
    expect(rows[0]).toHaveTextContent("Expired");
    expect(rows[0]).toHaveTextContent("Decal D-77");
    expect(rows[0]).toHaveTextContent("30 June 2027");
    expect(rows[1]).toHaveTextContent("Decal not issued");
    expect(rows[1]).toHaveTextContent("No expiry date");
  });

  it("says plainly when there are none", async () => {
    vi.mocked(loadMyParking).mockResolvedValue({
      ok: true,
      list: { count: 0, page: 1, size: 20, data: [] } as never,
    });
    render(await MyParkingPage(props("gaa")));
    expect(
      screen.getByText("No parking applications yet.")
    ).toBeInTheDocument();
  });

  it("links to the next page and reads the requested one", async () => {
    vi.mocked(loadMyParking).mockResolvedValue({
      ok: true,
      list: { count: 45, page: 2, size: 20, data: [permit({})] } as never,
    });
    render(await MyParkingPage(props("gaa", "2")));
    expect(loadMyParking).toHaveBeenCalledWith("tok-1", 2);
    expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute(
      "href",
      "/gaa/me/parking?page=3"
    );
    expect(screen.getByRole("link", { name: "Previous page" })).toHaveAttribute(
      "href",
      "/gaa/me/parking?page=1"
    );
  });

  it("treats a bad page as page 1", async () => {
    vi.mocked(loadMyParking).mockResolvedValue({
      ok: true,
      list: { count: 0, page: 1, size: 20, data: [] } as never,
    });
    render(await MyParkingPage(props("gaa", "0")));
    expect(loadMyParking).toHaveBeenCalledWith("tok-1", 1);
  });

  it("shows an alert, not an empty list, when the read fails", async () => {
    vi.mocked(loadMyParking).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await MyParkingPage(props("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your parking applications"
    );
    expect(
      screen.queryByText("No parking applications yet.")
    ).not.toBeInTheDocument();
  });

  it("refuses a slug outside the person's organisations without reading", async () => {
    render(await MyParkingPage(props("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyParking).not.toHaveBeenCalled();
  });
});
