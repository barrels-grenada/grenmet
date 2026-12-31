import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import {
  loadTrainingEmployees,
  loadTrainingRecords,
  loadTrainingRequirements,
} from "@/lib/hr-training";
import { lessonsOn } from "@/lib/lessons-switch";
import TrainingPage from "./page";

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
  TRAINING_PAGE_SIZE: 20,
  loadTrainingEmployees: vi.fn(),
  loadTrainingRecords: vi.fn(),
  loadTrainingRequirements: vi.fn(),
}));
vi.mock("./actions", () => ({ addTrainingRecordAction: vi.fn() }));

const GAA = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "gaa",
  name: "Grenada Airports Authority",
  scope: "ALL" as const,
};
const ADA_NAME = /Ada Lovelace/u;
const NEWEST_NOTICE = /Showing the newest 0 of 150/u;
const NEEDS_ACCESS = /open only to people given training/u;
const ADA = "33333333-3333-4333-8333-333333333333";

function props(searchParams: Record<string, string> = {}) {
  return {
    params: Promise.resolve({ orgSlug: "gaa" }),
    searchParams: Promise.resolve(searchParams),
  };
}

function employees(canCreate: boolean) {
  return {
    ok: true as const,
    value: {
      data: [
        {
          user_id: ADA,
          name: "Ada Lovelace",
          department_id: "ops",
          can_create: canCreate,
        },
      ],
      count: 1,
      page: 1,
      size: 20,
    },
  };
}

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [GAA],
  });
  vi.mocked(loadTrainingEmployees).mockReset();
  vi.mocked(loadTrainingRecords).mockReset();
  vi.mocked(loadTrainingRequirements)
    .mockReset()
    .mockResolvedValue({ ok: false, reason: "unavailable" });
});

describe("Training (/<orgSlug>/training)", () => {
  it("lists employees as plain links", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(true));
    render(await TrainingPage(props()));

    const link = screen.getByRole("link", { name: ADA_NAME });
    expect(link).toHaveAttribute("href", `/gaa/training?person=${ADA}`);
    expect(screen.queryByLabelText("Course")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Lessons" })).toBeInTheDocument();
  });

  it("has no tab for the lessons while they are switched off", async () => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(true));
    render(await TrainingPage(props()));
    expect(
      screen.getByRole("link", { name: "Who needs what" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Lessons" })
    ).not.toBeInTheDocument();
  });

  it("shows history and the add form for a person the caller may add for", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(true));
    vi.mocked(loadTrainingRecords).mockResolvedValue({
      ok: true,
      value: {
        data: [
          {
            id: "44444444-4444-4444-8444-444444444444",
            organisation_id: GAA.id,
            user_id: ADA,
            course_name: "Fire safety",
            provider: "GAA Academy",
            completed_on: "2026-12-01",
            result: "completed",
            expires_on: null,
            notes: null,
            department_id: "ops",
            created_by: ADA,
            created_at: "2026-12-01T10:00:00Z",
            can_manage: false,
          },
        ],
        count: 1,
        page: 1,
        size: 100,
        can_create: true,
      },
    });
    render(await TrainingPage(props({ person: ADA })));

    expect(screen.getByText("Fire safety")).toBeInTheDocument();
    expect(screen.getByLabelText("Course")).toBeRequired();
    expect(
      screen.getByRole("button", { name: "Save training record" })
    ).toBeInTheDocument();
  });

  it("hides the add form when the caller cannot add for that person", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(false));
    vi.mocked(loadTrainingRecords).mockResolvedValue({
      ok: true,
      value: { data: [], count: 0, page: 1, size: 100, can_create: false },
    });
    render(await TrainingPage(props({ person: ADA })));

    expect(screen.getByText("No training records found.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Course")).not.toBeInTheDocument();
  });

  it("says when the history is longer than the page", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(true));
    vi.mocked(loadTrainingRecords).mockResolvedValue({
      ok: true,
      value: { data: [], count: 150, page: 1, size: 100, can_create: false },
    });
    render(await TrainingPage(props({ person: ADA })));

    expect(screen.getByText(NEWEST_NOTICE)).toBeInTheDocument();
  });

  it("ignores a person id that is not a uuid", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(true));
    render(await TrainingPage(props({ person: "not-a-uuid" })));

    expect(loadTrainingRecords).not.toHaveBeenCalled();
  });

  it("never shows a failed history read as empty", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue(employees(true));
    vi.mocked(loadTrainingRecords).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await TrainingPage(props({ person: ADA })));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the training history"
    );
    expect(
      screen.queryByText("No training records found.")
    ).not.toBeInTheDocument();
  });

  it("says training access is needed on a refusal", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await TrainingPage(props()));

    expect(screen.getByText(NEEDS_ACCESS)).toBeInTheDocument();
  });

  it("shows an alert, not an empty list, when employees fail to load", async () => {
    vi.mocked(loadTrainingEmployees).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(await TrainingPage(props()));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load the employees"
    );
  });
});
