import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ readAccessReviews: vi.fn() }));
const gate = vi.hoisted(() => ({ requireGate: vi.fn() }));

vi.mock("@/lib/access-reviews-api", () => api);
vi.mock("@/lib/staff-gate", () => gate);
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@barrelsgd/auth", () => ({
  isAuthApiError: (error: unknown) =>
    typeof error === "object" && error !== null && "status" in error,
}));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/app/(console)/access-reviews/actions", () => ({
  recordAccessReviewAction: vi.fn(),
}));

const { default: AccessReviewsPage } = await import("./page");
const { ReviewsSection } = await import(
  "@/components/access-reviews/reviews-section"
);

const ROW = /Ada · console-staff · global/u;
const ROOT = /root@barrels.gd/u;
const NOT_REMOVED = /does not remove that access/u;
const NONE = /None/u;

const DATA = {
  superusers: ["root@barrels.gd"],
  assignments: [
    {
      id: "3f2b8c1e-9a4d-4e7f-8b2a-1c2d3e4f5a6b",
      user_id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      name: "Ada",
      role: "console-staff",
      scope: "global",
      department_id: null,
      effective_from: "2026-12-01T00:00:00Z",
      effective_to: null,
      is_superuser: true,
      permissions: ["user.read.all"],
    },
  ],
  reviews: [],
};

describe("access reviews page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the sign-in wall for someone who is not staff", async () => {
    gate.requireGate.mockResolvedValue({ status: "denied", email: "x@y.z" });
    await AccessReviewsPage({ searchParams: Promise.resolve({}) });
    expect(gate.requireGate).toHaveBeenCalledWith("/access-reviews");
  });

  it("lists assignments with retain and revoke forms that post without scripts", async () => {
    api.readAccessReviews.mockResolvedValue(DATA);
    render(await ReviewsSection({ accessToken: "tok" }));
    expect(screen.getByText(ROW)).toBeTruthy();
    expect(screen.getByText(ROOT)).toBeTruthy();
    expect(screen.getByText(NOT_REMOVED)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retain" }).getAttribute("value")
    ).toBe("RETAIN");
    expect(
      screen.getByRole("button", { name: "Revoke" }).getAttribute("value")
    ).toBe("REVOKE");
  });

  it("shows an empty state", async () => {
    api.readAccessReviews.mockResolvedValue({
      ...DATA,
      assignments: [],
      superusers: [],
    });
    render(await ReviewsSection({ accessToken: "tok" }));
    expect(screen.getByText("No assignments to review.")).toBeTruthy();
    expect(screen.getByText(NONE)).toBeTruthy();
  });

  it("shows fixed wording when the read is refused", async () => {
    api.readAccessReviews.mockRejectedValue(
      Object.assign(new Error("x"), { status: 403, detail: "no" })
    );
    render(await ReviewsSection({ accessToken: "tok" }));
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
