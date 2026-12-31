import type { LessonRecordPublic } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadLessonRecord } from "@/lib/hr-lessons";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { lessonsOn } from "@/lib/lessons-switch";
import LessonRecordPage from "./page";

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
vi.mock("@/lib/hr-lessons", () => ({ loadLessonRecord: vi.fn() }));

const ADA = "33333333-3333-4333-8333-333333333333";
const ENTRY = {
  recorded_at: "2027-01-06T01:30:00Z",
  recorded_by_name: "Joan Clarke",
  trained_by_name: "Grace Hopper",
  withdrawn_at: null,
  withdrawn_by_name: null,
};
const RECORD: LessonRecordPublic = {
  covers: ["Met"],
  job_hidden: false,
  department_name: "Met",
  lessons: [
    {
      check: {
        correct: 2,
        taken_at: "2027-01-05T15:00:00Z",
        total: 3,
        questions_changed: false,
        tries: 2,
      },
      department_name: "Met",
      ended: true,
      entries: [
        { ...ENTRY, id: "a", level: "with_help", taught_on: "2027-01-04" },
        {
          ...ENTRY,
          id: "b",
          level: "can_teach",
          taught_on: "2027-01-05",
          withdrawn_at: "2027-01-07T15:00:00Z",
          withdrawn_by_name: "Joan Clarke",
        },
      ],
      lesson_id: "one",
      level: "with_help",
      needed: false,
      number: 1,
      title: "Made-up lesson",
    },
    {
      check: null,
      department_name: "Met",
      ended: false,
      entries: [],
      lesson_id: "two",
      level: null,
      needed: true,
      number: 2,
      title: "Another one",
    },
  ],
  made_at: "2027-01-08T13:00:00Z",
  made_by_name: "Joan Clarke",
  name: "Ada Lovelace",
  position: "Observer",
  user_id: ADA,
  works_here: false,
};
const OPEN_TO = /open to the person, their supervisor and HR/u;

beforeEach(() => {
  vi.mocked(loadMyOrganisations).mockResolvedValue({
    ok: true,
    organisations: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Grenada Airports Authority",
        scope: "ALL",
        slug: "gaa",
      },
    ],
  });
});

const page = (person?: string) =>
  LessonRecordPage({
    params: Promise.resolve({ orgSlug: "gaa" }),
    searchParams: Promise.resolve({ person }),
  });

describe("Lesson record (/<orgSlug>/training/lessons/record)", () => {
  it("shows every level, who signed it off and what no longer counts", async () => {
    vi.mocked(loadLessonRecord).mockResolvedValue({ ok: true, value: RECORD });
    render(await page(ADA));
    expect(loadLessonRecord).toHaveBeenCalledWith(
      "tok-1",
      "11111111-1111-4111-8111-111111111111",
      ADA
    );
    const [, , withdrawn, helped, open] = screen.getAllByRole("row");
    expect(withdrawn).toHaveTextContent("1. Made-up lesson");
    expect(withdrawn).toHaveTextContent("Withdrawn 7 Jan 2027 by Joan Clarke");
    expect(withdrawn).not.toHaveTextContent("Counts now");
    expect(withdrawn).toHaveTextContent("2 of 3 right on 5 Jan 2027, 2 tries");
    // Signed off in the evening of the 5th in Grenada.
    expect(
      within(helped as HTMLElement)
        .getAllByRole("cell")
        .map((item) => item.textContent)
    ).toEqual([
      "Done with helpCounts now",
      "4 Jan 2027",
      "Grace Hopper",
      "Joan Clarke5 Jan 2027",
    ]);
    expect(open).toHaveTextContent("No level recorded");
    expect(screen.getByText("0 of 1 done alone")).toBeInTheDocument();
    expect(
      screen.getByText("Met (does not work here today)")
    ).toBeInTheDocument();
  });

  it("does not call hidden what is only not recorded, or the other way round", async () => {
    const unknown = { department_name: null, lessons: [], position: null };
    vi.mocked(loadLessonRecord).mockResolvedValue({
      ok: true,
      value: { ...RECORD, ...unknown, job_hidden: true, works_here: true },
    });
    const moved = render(await page(ADA));
    // Department, position and the lessons needed there.
    expect(screen.getAllByText("Not shown to you")).toHaveLength(3);
    moved.unmount();
    vi.mocked(loadLessonRecord).mockResolvedValue({
      ok: true,
      value: { ...RECORD, ...unknown },
    });
    render(await page(ADA));
    expect(screen.queryByText("Not shown to you")).not.toBeInTheDocument();
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No lessons are recorded for this person in the departments you can see."
      )
    ).toBeInTheDocument();
  });

  it("prints the record without the page around it", async () => {
    vi.mocked(loadLessonRecord).mockResolvedValue({ ok: true, value: RECORD });
    const { container } = render(await page());
    expect(loadLessonRecord).toHaveBeenLastCalledWith(
      "tok-1",
      expect.any(String),
      undefined
    );
    const paper = container.querySelector("[data-print-only]") as HTMLElement;
    expect(within(paper).getByRole("table")).toBeInTheDocument();
    expect(within(paper).getByText("Ada Lovelace")).toBeInTheDocument();
    expect(within(paper).queryByRole("button")).not.toBeInTheDocument();
    expect(within(paper).queryByRole("link")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Print or save as PDF" })
    ).toBeInTheDocument();
  });

  it("says who may open it when it is refused", async () => {
    vi.mocked(loadLessonRecord).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await page(ADA));
    expect(screen.getByRole("alert")).toHaveTextContent(OPEN_TO);
  });

  it("is not there for a wrong address or while it is switched off", async () => {
    const missing = "NEXT_HTTP_ERROR_FALLBACK;404";
    await expect(page("ada")).rejects.toThrow(missing);
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    await expect(page(ADA)).rejects.toThrow(missing);
  });
});

it("lets long names and titles wrap in the print table", async () => {
  const long = "Unbroken".repeat(30);
  const [lesson] = RECORD.lessons;
  if (!lesson) {
    throw new Error("Expected a lesson in the record fixture");
  }
  vi.mocked(loadLessonRecord).mockResolvedValue({
    ok: true,
    value: {
      ...RECORD,
      name: long,
      lessons: [
        {
          ...lesson,
          title: long,
          entries: lesson.entries.map((entry) => ({
            ...entry,
            trained_by_name: long,
          })),
        },
      ],
    },
  });
  render(await page(ADA));
  const paper = screen.getByRole("article");
  expect(paper).toHaveClass("[overflow-wrap:anywhere]");
  const table = within(paper).getByRole("table");
  expect(table).toHaveClass("table-fixed", "print:min-w-0");
  expect(
    within(table).getByRole("rowheader", { name: new RegExp(long, "u") })
  ).toHaveTextContent(long);
  expect(within(table).getAllByRole("cell", { name: long })).toHaveLength(2);
});
