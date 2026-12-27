import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadTrainingMatrix, loadTrainingRecords } from "@/lib/hr-training";
import MyTrainingPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "hr@example.com",
    name: null,
    userId: "22222222-2222-4222-8222-222222222222",
  })),
}));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-training", () => ({
  TRAINING_PAGE_SIZE: 20,
  loadTrainingMatrix: vi.fn(),
  loadTrainingRecords: vi.fn(),
}));

const FROM_THE_FIRST_DAY = /from your first day at work until your last/u;
const USER = "22222222-2222-4222-8222-222222222222";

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

describe("My training (/<orgSlug>/me/training)", () => {
  it("pages the history, so that older records can be reached", async () => {
    vi.mocked(loadTrainingMatrix).mockResolvedValue({
      ok: true,
      value: {
        count: 1,
        courses: [],
        data: [
          {
            cells: [],
            department_id: "ops",
            department_name: "Operations",
            name: "Ada Lovelace",
            position: null,
            user_id: USER,
          },
        ],
        departments: [],
        page: 1,
        size: 25,
        reminder_days: [90, 14],
        totals: { ended: 0, ends_soon: 0, missing: 0, valid: 0 },
      },
    });
    vi.mocked(loadTrainingRecords).mockResolvedValue({
      ok: true,
      value: { can_create: false, count: 41, data: [], page: 2, size: 20 },
    });
    render(
      await MyTrainingPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({ page: "2" }),
      })
    );
    expect(loadTrainingRecords).toHaveBeenCalledWith(
      "tok-1",
      "11111111-1111-4111-8111-111111111111",
      null,
      false,
      { page: 2, size: 20 }
    );
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    expect(
      screen.getByText(
        "You get a reminder 90 and 14 days before training ends."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/gaa/me/training?page=3"
    );
  });

  it.each(["left", "unavailable"])(
    "keeps the history without a matrix row: %s",
    async (reason) => {
      vi.mocked(loadTrainingMatrix).mockResolvedValue(
        reason === "left"
          ? {
              ok: true,
              value: {
                count: 0,
                courses: [],
                data: [],
                departments: [],
                page: 1,
                size: 25,
                reminder_days: [60],
                totals: { ended: 0, ends_soon: 0, missing: 0, valid: 0 },
              },
            }
          : { ok: false, reason: "unavailable" }
      );
      vi.mocked(loadTrainingRecords).mockResolvedValue({
        ok: true,
        value: { can_create: false, count: 0, data: [], page: 1, size: 20 },
      });
      render(
        await MyTrainingPage({
          params: Promise.resolve({ orgSlug: "gaa" }),
          searchParams: Promise.resolve({}),
        })
      );
      expect(
        screen.getByRole("heading", { name: "Training I have done" })
      ).toBeInTheDocument();
      expect(screen.queryByText("Training I need")).not.toBeInTheDocument();
      // Also read by somebody who has a record and starts later.
      expect(screen.queryAllByText(FROM_THE_FIRST_DAY)).toHaveLength(
        reason === "left" ? 1 : 0
      );
    }
  );
});
