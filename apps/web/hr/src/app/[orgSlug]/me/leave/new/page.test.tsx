import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyEmployment } from "@/lib/hr-me-employment";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import RequestLeavePage from "./page";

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
vi.mock("@/lib/hr-me-employment", () => ({ loadMyEmployment: vi.fn() }));
vi.mock("@/app/[orgSlug]/me/leave/actions", () => ({
  requestLeaveAction: vi.fn(),
}));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "SELF" as const,
};

const NO_CURRENT_EMPLOYMENT_RECORD_RE = /no current employment record/u;
const NO_DEPARTMENT_YET_RE = /no department yet/u;

function params(orgSlug: string) {
  return { params: Promise.resolve({ orgSlug }) };
}

function employment(departmentId: string | null) {
  return {
    ok: true as const,
    employment: {
      department_id: departmentId,
      department_name: "Forecasting",
    } as never,
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      organisations: [GAA],
    });
  vi.mocked(loadMyEmployment).mockReset();
});

describe("request leave (/<orgSlug>/me/leave/new)", () => {
  it("shows the form with the person's own department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue(employment("dept-1"));
    render(await RequestLeavePage(params("gaa")));

    expect(loadMyEmployment).toHaveBeenCalledWith("tok-1", GAA.id);
    expect(
      screen.getByRole("heading", { name: "Request leave" })
    ).toBeInTheDocument();
    expect(screen.getByText("Forecasting")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Send leave request" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Back to my leave" })
    ).toHaveAttribute("href", "/gaa/me/leave");
  });

  it("refuses a slug outside the person's organisations without reading employment", async () => {
    render(await RequestLeavePage(params("other")));
    expect(
      screen.getByText("No access to this organisation")
    ).toBeInTheDocument();
    expect(loadMyEmployment).not.toHaveBeenCalled();
  });

  it("shows no form when there is no employment record or no department", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "not-employed",
    });
    const { unmount } = render(await RequestLeavePage(params("gaa")));
    expect(
      screen.getByText(NO_CURRENT_EMPLOYMENT_RECORD_RE)
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    unmount();

    vi.mocked(loadMyEmployment).mockResolvedValue(employment(null));
    render(await RequestLeavePage(params("gaa")));
    expect(screen.getByText(NO_DEPARTMENT_YET_RE)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows an alert, not a form, when the employment read fails", async () => {
    vi.mocked(loadMyEmployment).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await RequestLeavePage(params("gaa")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load your employment record"
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
