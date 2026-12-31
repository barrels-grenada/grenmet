import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadProgress } from "@/lib/hr-lessons";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { loadTrainingMatrix, loadTrainingRecords } from "@/lib/hr-training";
import { lessonsOn } from "@/lib/lessons-switch";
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
vi.mock("@/lib/lessons-switch", () => ({ lessonsOn: vi.fn(async () => true) }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-lessons", () => ({ loadProgress: vi.fn() }));
vi.mock("@/lib/hr-training", () => ({
  TRAINING_PAGE_SIZE: 20,
  loadTrainingMatrix: vi.fn(),
  loadTrainingRecords: vi.fn(),
}));

const FROM_THE_FIRST_DAY = /from your first day at work until your last/u;
const LESSON_LINK = /^1\. Made-up lesson/u;
const LESSONS_UNAVAILABLE = /We could not load your lessons/u;
const USER = "22222222-2222-4222-8222-222222222222";

const LESSON = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.mocked(loadProgress).mockResolvedValue({
    ok: true,
    value: {
      count: 1,
      data: [
        {
          can_open_record: true,
          cells: [
            {
              can_withdraw: false,
              entry_id: LESSON,
              lesson_id: LESSON,
              level: "with_help",
              may_give: [],
              taught_on: "2027-01-05",
              trained_by_name: "Grace Hopper",
            },
          ],
          left: 1,
          name: "Ada Lovelace",
          paths: ["Basics"],
          user_id: USER,
        },
      ],
      department: { id: "ops", name: "Operations" },
      departments: [],
      lessons: [
        {
          id: LESSON,
          has_text: false,
          question_count: 0,
          updated_at: "2027-01-05T12:00:00.123456Z",
          recording_url: null,
          link_url: "https://lessons.example.org/1",
          minutes: 5,
          number: 1,
          title: "Made-up lesson",
        },
      ],
      page: 1,
      size: 50,
    },
  });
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
    expect(loadProgress).toHaveBeenCalledWith(
      "tok-1",
      "11111111-1111-4111-8111-111111111111",
      { ownOnly: true }
    );
    expect(screen.getByRole("link", { name: LESSON_LINK })).toHaveAttribute(
      "href",
      "https://lessons.example.org/1"
    );
    expect(screen.getByText("Done with help")).toBeInTheDocument();
    expect(
      screen.getByText("5 Jan 2027, taught by Grace Hopper · 5 minutes")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "My lesson record to print" })
    ).toHaveAttribute("href", "/gaa/training/lessons/record");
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

  it("asks for no lessons while they are switched off", async () => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    vi.mocked(loadProgress).mockClear();
    const refused = { ok: false, reason: "unavailable" } as const;
    vi.mocked(loadTrainingMatrix).mockResolvedValue(refused);
    vi.mocked(loadTrainingRecords).mockResolvedValue(refused);
    render(
      await MyTrainingPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(loadProgress).not.toHaveBeenCalled();
    expect(screen.queryByText("My lessons")).not.toBeInTheDocument();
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

it.each([true, false])(
  "keeps the lesson record link with no active cells (works here: %s)",
  async (worksHere) => {
    const current = await loadProgress("tok-1", "gaa");
    if (!current.ok) {
      throw new Error("Expected the progress fixture");
    }
    vi.mocked(loadProgress).mockResolvedValue({
      ok: true,
      value: {
        ...current.value,
        data: worksHere
          ? current.value.data.map((row) => ({ ...row, cells: [] }))
          : [],
      },
    });
    vi.mocked(loadTrainingMatrix).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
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
      screen.getByRole("link", { name: "My lesson record to print" })
    ).toHaveAttribute("href", "/gaa/training/lessons/record");
    if (worksHere) {
      expect(screen.getByRole("link", { name: LESSON_LINK })).toHaveAttribute(
        "href",
        `/gaa/training/lessons/${LESSON}`
      );
      expect(screen.queryByText("Not started")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Record" })
      ).not.toBeInTheDocument();
    } else {
      expect(
        screen.getByText("No current lessons to show.")
      ).toBeInTheDocument();
    }
  }
);

it.each(["not-granted", "unavailable"] as const)(
  "keeps the lesson record link when progress is %s",
  async (reason) => {
    vi.mocked(loadProgress).mockResolvedValue({ ok: false, reason });
    vi.mocked(loadTrainingMatrix).mockResolvedValue({ ok: false, reason });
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
      screen.getByRole("link", { name: "My lesson record to print" })
    ).toHaveAttribute("href", "/gaa/training/lessons/record");
    if (reason === "not-granted") {
      expect(
        screen.getByText("No current lessons to show.")
      ).toBeInTheDocument();
      expect(screen.queryByText(LESSONS_UNAVAILABLE)).toBeNull();
    } else {
      expect(screen.getByText(LESSONS_UNAVAILABLE)).toHaveAttribute(
        "role",
        "alert"
      );
    }
  }
);
