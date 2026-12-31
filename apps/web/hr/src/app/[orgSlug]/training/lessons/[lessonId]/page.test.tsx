import type { TrainingLessonDetail } from "@barrelsgd/api-client";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerLessonAction,
  writeLessonTextAction,
} from "@/app/[orgSlug]/training/lessons/actions";
import { LayoutAccountProvider } from "@/components/account-form";
import { loadLesson } from "@/lib/hr-lessons";
import { loadMyOrganisations } from "@/lib/hr-organisations";
import { lessonsOn } from "@/lib/lessons-switch";
import LessonPage from "./page";

const ACCOUNT = "22222222-2222-4222-8222-222222222222";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    email: "ada@example.com",
    name: null,
    userId: ACCOUNT,
  })),
}));
vi.mock("@/lib/lessons-switch", () => ({ lessonsOn: vi.fn(async () => true) }));
vi.mock("@/lib/hr-organisations", () => ({ loadMyOrganisations: vi.fn() }));
vi.mock("@/lib/hr-lessons", () => ({ loadLesson: vi.fn() }));
vi.mock("@/app/[orgSlug]/training/lessons/actions", () => ({
  answerLessonAction: vi.fn(),
  endCourseItemAction: vi.fn(),
  saveLessonAction: vi.fn(),
  savePathAction: vi.fn(),
  writeLessonTextAction: vi.fn(),
}));

const LESSON: TrainingLessonDetail = {
  body: "## Steps\n1. Press **Save**.\n2. <img src=x onerror=alert(1)>",
  can_answer: true,
  can_set: false,
  department: { id: "met", name: "Met" },
  has_text: true,
  id: "33333333-3333-4333-8333-333333333333",
  link_url: null,
  minutes: 5,
  my_check: null,
  number: 3,
  question_count: 1,
  updated_at: "2027-01-05T12:00:00.123456Z",
  questions: [{ id: "Q1", options: ["No", "Yes"], question: "Is it made up?" }],
  questions_version: "v1",
  recording_url: "https://recordings.example.org/3",
  title: "Made-up lesson",
};
const REASON = /Nothing here is real/u;
const RECORDING = /^Watch the recording/u;

async function open(changes: Partial<TrainingLessonDetail> = {}) {
  vi.mocked(loadLesson).mockResolvedValue({
    ok: true,
    value: { ...LESSON, ...changes },
  });
  render(
    <LayoutAccountProvider account={ACCOUNT}>
      {await page()}
    </LayoutAccountProvider>
  );
  // The organisation of the page, so a lesson of another one is not found.
  expect(loadLesson).toHaveBeenCalledWith(
    expect.anything(),
    "11111111-1111-4111-8111-111111111111",
    LESSON.id
  );
}

const page = () =>
  LessonPage({
    params: Promise.resolve({ lessonId: LESSON.id, orgSlug: "gaa" }),
  });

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

describe("Lesson (/<orgSlug>/training/lessons/<lessonId>)", () => {
  it("shows the text as elements and never reads HTML in it", async () => {
    await open();
    expect(screen.getByRole("heading", { name: "Steps" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Save").tagName).toBe("STRONG");
    expect(
      screen.getByText("<img src=x onerror=alert(1)>")
    ).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: RECORDING })).toHaveAttribute(
      "href",
      "https://recordings.example.org/3"
    );
    expect(screen.queryByLabelText("Text")).not.toBeInTheDocument();
  });

  it("wraps a long title on the lesson page", async () => {
    const title = "Unbroken".repeat(25);
    await open({ title });
    const heading = screen.getByRole("heading", {
      level: 1,
      name: `3. ${title}`,
    });
    expect(heading.firstElementChild).toHaveClass("[overflow-wrap:anywhere]");
  });

  it("shows the answers after answering and keeps what was chosen", async () => {
    vi.mocked(answerLessonAction).mockResolvedValue({
      checked: {
        answers: [
          {
            correct_index: 1,
            question_id: "Q1",
            right: false,
            why: "Nothing here is real.",
          },
        ],
        result: {
          correct: 0,
          taken_at: "2027-01-05T12:00:00Z",
          total: 1,
          questions_changed: false,
          tries: 1,
        },
      },
      message: "0 of 1 right.",
      status: "done",
    });
    await open();
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("No"));
    fireEvent.click(screen.getByRole("button", { name: "Check my answers" }));
    expect(await screen.findByText(REASON)).toHaveTextContent(
      "Not right. The answer is: Yes. Nothing here is real."
    );
    expect(screen.getByLabelText("No")).toBeChecked();
    const sent = vi.mocked(answerLessonAction).mock.calls[0]?.[1];
    expect(sent?.get("answer:Q1")).toBe("0");
    expect(sent?.get("questions_version")).toBe("v1");
    expect(sent?.get("page_account")).toBe(ACCOUNT);
  });

  it("keeps the focus on the button while it checks", async () => {
    vi.mocked(answerLessonAction).mockReset();
    let finish = (_state: { status: "error"; message: string }) => {
      /* set below */
    };
    vi.mocked(answerLessonAction).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    await open();
    fireEvent.click(screen.getByLabelText("No"));
    const button = screen.getByRole("button", { name: "Check my answers" });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByText("Checking…")).toHaveFocus();
    // Pressed again while it checks: one answer is sent.
    fireEvent.submit(button.closest("form") as HTMLFormElement);
    finish({ message: "Try again.", status: "error" });
    expect(await screen.findByText("Try again.")).toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(answerLessonAction).toHaveBeenCalledOnce();
  });

  it("does not let somebody of another department answer", async () => {
    await open({ can_answer: false });
    expect(screen.getByLabelText("Yes")).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Check my answers" })
    ).not.toBeInTheDocument();
  });

  it("keeps what was typed when saving fails", async () => {
    vi.mocked(writeLessonTextAction).mockResolvedValue({
      message: "Could not save.",
      status: "error",
    });
    await open({ body: null, can_set: true, has_text: false });
    const field = screen.getByRole("textbox", { hidden: true });
    fireEvent.change(field, { target: { value: "Long work" } });
    fireEvent.click(
      screen.getByRole("button", { hidden: true, name: "Save text" })
    );
    await waitFor(() =>
      expect(screen.getByText("Could not save.")).toBeInTheDocument()
    );
    expect(field).toHaveValue("Long work");
  });

  it("is not there while the lessons are switched off", async () => {
    vi.mocked(lessonsOn).mockResolvedValueOnce(false);
    await expect(page()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("says when the lesson is not for this person", async () => {
    vi.mocked(loadLesson).mockResolvedValue({
      ok: false,
      reason: "not-granted",
    });
    render(await page());
    expect(screen.getByRole("alert")).toHaveTextContent("another department");
  });
});
