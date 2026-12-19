import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiError, ORG_ID, session } from "@/test/studio";

const reportError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-error", () => ({ reportError }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(() => Promise.resolve(session)),
}));
vi.mock("@/lib/studio-api", () => ({ listMyOrganisations: vi.fn() }));
vi.mock("@/lib/business-signup", () => ({ getSignupStatus: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/studio",
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));

import { getSignupStatus } from "@/lib/business-signup";
import { listMyOrganisations } from "@/lib/studio-api";
import StudioPage from "./page";

const EMAIL = /maya@example.com/u;
const PALM = /Palm Studio/u;
const FREE_30 = /Free for 30 days/u;

const org = (slug: string, name: string) => ({
  id: ORG_ID,
  name,
  slug,
  role: "member" as const,
});

beforeEach(() => {
  vi.mocked(listMyOrganisations).mockReset();
  vi.mocked(getSignupStatus).mockResolvedValue({
    enabled: false,
    trialDays: 30,
  });
  reportError.mockReset();
});

describe("studio organisation picker", () => {
  it("goes straight to Today when there is exactly one business", async () => {
    vi.mocked(listMyOrganisations).mockResolvedValue([
      org("sea-salt", "Sea Salt"),
    ]);
    await expect(StudioPage()).rejects.toHaveProperty(
      "message",
      "NEXT_REDIRECT /studio/sea-salt"
    );
  });

  it("says Barrels sets businesses up while sign-up is off, and how to join one", async () => {
    vi.mocked(listMyOrganisations).mockResolvedValue([]);
    render(await StudioPage());
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "You are not part of a business yet",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "support@barrels.gd" })
    ).toHaveAttribute("href", "mailto:support@barrels.gd");
    expect(
      screen.queryByRole("link", { name: "Start your business" })
    ).not.toBeInTheDocument();
    const address = screen.getByText(EMAIL);
    expect(address.tagName).toBe("SPAN");
    expect(address.parentElement?.textContent).toContain(
      "Ask its owner to invite maya@example.com, then refresh this page."
    );
    expect(
      screen.getByRole("link", { name: "See how Barrels Bookings works" })
    ).toHaveAttribute("href", "/");
  });

  it("offers Start your business while sign-up is on (#2048)", async () => {
    vi.mocked(listMyOrganisations).mockResolvedValue([]);
    vi.mocked(getSignupStatus).mockResolvedValue({
      enabled: true,
      trialDays: 30,
    });
    render(await StudioPage());
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Start taking bookings online",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Start your business" })
    ).toHaveAttribute("href", "/studio/signup");
    expect(screen.getByText(FREE_30)).toBeInTheDocument();
    expect(screen.getByText(EMAIL)).toBeInTheDocument();
  });

  it("lists each business with its role when there are several", async () => {
    vi.mocked(listMyOrganisations).mockResolvedValue([
      org("sea-salt", "Sea Salt"),
      org("palm", "Palm Studio"),
    ]);
    render(await StudioPage());
    const link = screen.getByRole("link", { name: PALM });
    expect(link).toHaveAttribute("href", "/studio/palm");
    expect(screen.getAllByText("Member")).toHaveLength(2);
  });

  it("sends an ended session to sign-in", async () => {
    vi.mocked(listMyOrganisations).mockRejectedValue(apiError(401));
    await expect(StudioPage()).rejects.toHaveProperty(
      "message",
      expect.stringContaining("NEXT_REDIRECT /signin?")
    );
  });

  it("reports and shows a next step when the API is down", async () => {
    vi.mocked(listMyOrganisations).mockRejectedValue(apiError(503));
    render(await StudioPage());
    expect(screen.getByRole("alert")).toHaveTextContent("Try again");
    expect(reportError).toHaveBeenCalledWith(expect.anything(), "studio");
  });
});
