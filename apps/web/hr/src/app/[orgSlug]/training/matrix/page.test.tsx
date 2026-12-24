import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadTrainingMatrix } from "@/lib/hr-training";
import { lessonsOn } from "@/lib/lessons-switch";
import TrainingMatrixPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/lessons-switch", () => ({ lessonsOn: vi.fn(async () => true) }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-training", () => ({
  MATRIX_PAGE_SIZE: 25,
  loadTrainingMatrix: vi.fn(),
}));

const NOBODY = "There are no current employees to show.";

async function show(
  count: number,
  page: string,
  more: Record<string, string[]> = {}
) {
  vi.mocked(loadTrainingMatrix).mockResolvedValue({
    ok: true,
    value: {
      count,
      courses: [{ key: "first aid", name: "First aid" }],
      data: [],
      departments: [],
      page: Number(page),
      size: 25,
      reminder_days: [90, 14],
      totals: { ended: 0, ends_soon: 0, missing: count, valid: 0 },
    },
  });
  render(
    await TrainingMatrixPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({ page, ...more }),
    })
  );
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "gaa",
        name: "Grenada Airports Authority",
        scope: "ALL",
      },
    ],
  });
});

describe("Training matrix (/<orgSlug>/training/matrix)", () => {
  it("never says that nobody works here on a page past the end", async () => {
    await show(60, "9");
    expect(screen.queryByText(NOBODY)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Go to the last page" })
    ).toHaveAttribute("href", "/gaa/training/matrix?page=3");
  });

  it("takes the first of a value that the address repeats", async () => {
    await show(0, "1", { action: ["1", "0"], search: ["ada", "bo"] });
    expect(loadTrainingMatrix).toHaveBeenLastCalledWith(
      "tok-1",
      expect.any(String),
      { departmentId: "", needsAction: true, page: 1, search: "ada" }
    );
  });

  it("has no tab for the lessons while they are switched off", async () => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    await show(0, "1");
    expect(
      screen.queryByRole("link", { name: "Lessons" })
    ).not.toBeInTheDocument();
  });

  it("says so when there is nobody", async () => {
    await show(0, "1");
    expect(screen.getByText(NOBODY)).toBeInTheDocument();
  });
});
