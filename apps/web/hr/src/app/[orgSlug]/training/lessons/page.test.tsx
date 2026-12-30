import type {
  TrainingCoursePublic,
  TrainingLevel,
  TrainingProgressPublic,
} from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadCourse, loadProgress } from "@/lib/hr-lessons";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { lessonsOn } from "@/lib/lessons-switch";
import LessonsPage from "./page";
import LessonSetupPage from "./setup/page";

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
vi.mock("@/lib/hr-lessons", () => ({
  loadCourse: vi.fn(),
  loadProgress: vi.fn(),
  PROGRESS_PAGE_SIZE: 50,
}));
vi.mock("@/app/[orgSlug]/training/lessons/actions", () => ({
  endCourseItemAction: vi.fn(),
  loadCourseFileAction: vi.fn(),
  recordLevelAction: vi.fn(),
  saveLessonAction: vi.fn(),
  savePathAction: vi.fn(),
  withdrawLevelAction: vi.fn(),
}));

const LESSON = {
  id: "33333333-3333-4333-8333-333333333333",
  has_text: false,
  question_count: 0,
  updated_at: "2027-01-05T12:00:00.123456Z",
  recording_url: null,
  link_url: null,
  minutes: 10,
  number: 3,
  title: "Made-up lesson",
};
const ADA = { name: "Ada Lovelace", user_id: "a" };
const GRACE = { name: "Grace Hopper", user_id: "g" };

const RECORD_LINK = "Lesson record to print";

function progress(mayGive: TrainingLevel[]): TrainingProgressPublic {
  return {
    count: 1,
    data: [
      {
        ...ADA,
        // Only a manager here may also give "can teach".
        can_open_record: mayGive.includes("can_teach"),
        cells: [
          {
            can_withdraw: false,
            lesson_id: LESSON.id,
            level: null,
            may_give: mayGive,
          },
        ],
        left: 1,
        paths: ["Observers"],
      },
    ],
    department: { id: "met", name: "Met" },
    departments: [{ id: "met", name: "Met" }],
    lessons: [LESSON],
    page: 1,
    size: 50,
  };
}

const NUMBER = { hidden: true, name: /^Number/u };

function course(may: boolean): TrainingCoursePublic {
  return {
    next_number: 21,
    can_remove: may,
    can_set: may,
    department: { id: "met", name: "Met" },
    departments: [{ id: "met", name: "Met" }],
    lessons: [LESSON],
    paths: [
      {
        everyone: false,
        id: "p",
        lesson_ids: [LESSON.id],
        member_ids: may ? [ADA.user_id] : [],
        name: "Observers",
        updated_at: LESSON.updated_at,
      },
    ],
    people: may ? [ADA, GRACE] : [],
  };
}

async function open(mayGive: TrainingLevel[], may: boolean) {
  vi.mocked(loadProgress).mockResolvedValue({
    ok: true,
    value: progress(mayGive),
  });
  vi.mocked(loadCourse).mockResolvedValue({ ok: true, value: course(may) });
  render(
    await LessonsPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
}

const optionsOf = (label: string) =>
  within(screen.getByLabelText(label))
    .getAllByRole("option", { hidden: true })
    .map((option) => option.textContent);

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

describe("Lessons (/<orgSlug>/training/lessons)", () => {
  it("lets a manager name who taught and make somebody a trainer", async () => {
    await open(["seen", "with_help", "alone", "can_teach"], true);
    expect(loadCourse).toHaveBeenLastCalledWith(
      "tok-1",
      "11111111-1111-4111-8111-111111111111",
      "met"
    );
    expect(screen.getByText("1 of 1 left")).toBeInTheDocument();
    expect(optionsOf("How far they came")).toContain("Can teach");
    expect(screen.getByLabelText("How far they came")).toHaveClass(
      "text-base",
      "sm:text-sm"
    );
    // Never the learner.
    expect(optionsOf("Taught by")).toEqual(["Me", "Grace Hopper"]);
    expect(
      screen.getByRole("link", { name: "Set up lessons and paths" })
    ).toHaveAttribute("href", "/gaa/training/lessons/setup?department=met");
    expect(
      screen.getByRole("link", { hidden: true, name: RECORD_LINK })
    ).toHaveAttribute(
      "href",
      `/gaa/training/lessons/record?person=${ADA.user_id}`
    );
  });

  it("offers a trainer the three levels and only their own teaching", async () => {
    await open(["seen", "with_help", "alone"], false);
    expect(optionsOf("How far they came")).toEqual([
      "Choose a level",
      "Seen",
      "Done with help",
      "Done alone",
    ]);
    expect(screen.queryByLabelText("Taught by")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { hidden: true, name: RECORD_LINK })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Set up lessons and paths" })
    ).not.toBeInTheDocument();
  });

  it("shows no form to somebody who may not record", async () => {
    await open([], false);
    expect(screen.getByText("Not started")).toBeInTheDocument();
    expect(
      screen.queryByLabelText("How far they came")
    ).not.toBeInTheDocument();
  });

  it("starts loading the requested course before progress answers", async () => {
    vi.mocked(loadCourse)
      .mockClear()
      .mockResolvedValue({ ok: true, value: course(false) });
    vi.mocked(loadProgress).mockImplementationOnce(async () => {
      await Promise.resolve();
      expect(loadCourse).toHaveBeenCalledWith(
        "tok-1",
        "11111111-1111-4111-8111-111111111111",
        "met"
      );
      return { ok: true, value: progress([]) };
    });
    await LessonsPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({ department: "met" }),
    });
  });

  it("keeps the way to the setup for somebody who sees no progress", async () => {
    vi.mocked(loadCourse).mockResolvedValue({ ok: true, value: course(true) });
    vi.mocked(loadProgress).mockResolvedValue({
      ok: true,
      value: { ...progress([]), count: 0, data: [], department: null },
    });
    render(
      await LessonsPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(loadCourse).toHaveBeenLastCalledWith(
      "tok-1",
      "11111111-1111-4111-8111-111111111111",
      ""
    );
    expect(
      screen.getByRole("link", { name: "Set up lessons and paths" })
    ).toBeInTheDocument();
  });

  it("does not read a failed load as an empty list", async () => {
    vi.mocked(loadProgress).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    vi.mocked(loadCourse).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    render(
      await LessonsPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent("could not load");
  });

  it("offers a way back to available lessons when a department is refused", async () => {
    vi.mocked(loadProgress).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    vi.mocked(loadCourse).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(
      await LessonsPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({ department: "old", page: "2" }),
      })
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You cannot see lessons in this department."
    );
    expect(
      screen.getByRole("link", { name: "View available lessons" })
    ).toHaveAttribute("href", "/gaa/training/lessons");
  });
});

describe("Lessons that are switched off", () => {
  it.each([
    ["the list", LessonsPage],
    ["the setup", LessonSetupPage],
  ])("does not find %s", async (_name, Page) => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    await expect(
      Page({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({}),
      })
    ).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });
});

describe("Set up lessons (/<orgSlug>/training/lessons/setup)", () => {
  async function openSetup(may: boolean) {
    vi.mocked(loadCourse).mockResolvedValue({ ok: true, value: course(may) });
    render(
      await LessonSetupPage({
        params: Promise.resolve({ orgSlug: "gaa" }),
        searchParams: Promise.resolve({ department: "met" }),
      })
    );
  }

  it("asks for a number only when a lesson is new", async () => {
    await openSetup(true);
    // One field only, so the form of a lesson that is there has none.
    expect(screen.getByRole("spinbutton", NUMBER)).toHaveValue(21);
  });

  it("shows a path as its lesson numbers and its people", async () => {
    await openSetup(true);
    expect(screen.getByText("1 person · lessons 3")).toBeInTheDocument();
    const form = screen.getByRole("form", {
      hidden: true,
      name: "Change Observers",
    });
    const lessonForm = screen.getByRole("form", {
      hidden: true,
      name: "Change Made-up lesson",
    });
    for (const editor of [form, lessonForm]) {
      expect(new FormData(editor as HTMLFormElement).get("updated_at")).toBe(
        LESSON.updated_at
      );
    }
    expect(within(form).getByLabelText("Ada Lovelace")).toBeChecked();
    expect(within(form).getByLabelText("Grace Hopper")).not.toBeChecked();
  });

  it("changes nothing for somebody without the right", async () => {
    await openSetup(false);
    expect(screen.getByRole("alert")).toHaveTextContent("cannot change");
    expect(screen.queryByText("Add a lesson")).not.toBeInTheDocument();
  });
});

it("shows chosen people when a remove-only reader cannot see the members", async () => {
  vi.mocked(loadCourse).mockResolvedValue({
    ok: true,
    value: { ...course(false), can_remove: true },
  });
  render(
    await LessonSetupPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({ department: "met" }),
    })
  );
  expect(screen.getByText("Chosen people · lessons 3")).toBeInTheDocument();
});

it("describes the empty behind list in terms of the lessons shown", async () => {
  vi.mocked(loadProgress).mockResolvedValue({
    ok: true,
    value: { ...progress([]), count: 0, data: [] },
  });
  vi.mocked(loadCourse).mockResolvedValue({ ok: true, value: course(false) });
  render(
    await LessonsPage({
      params: Promise.resolve({ orgSlug: "gaa" }),
      searchParams: Promise.resolve({ behind: "1" }),
    })
  );
  expect(
    screen.getByText("Nobody has any of the lessons shown here left.")
  ).toBeInTheDocument();
});
