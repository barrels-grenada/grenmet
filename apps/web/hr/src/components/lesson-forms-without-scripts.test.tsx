import type { TrainingProgressPerson } from "@barrelsgd/api-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  loadCourseFileAction,
  saveLessonAction,
  savePathAction,
  writeLessonTextAction,
} from "@/app/[orgSlug]/training/lessons/actions";
import { CourseFileForm } from "@/components/course-file-form";
import {
  LessonForm,
  LessonTextForm,
  PathForm,
} from "@/components/course-forms";
import { LessonCheck } from "@/components/lesson-check";
import { PersonRow } from "@/components/lesson-level-forms";
import { useKeptForm } from "@/lib/use-kept-form";

// With scripts off the server draws the page again with the answer already in it.
vi.mock("@/lib/use-kept-form", async (original) => ({
  useKeptForm: vi.fn(
    (await original<typeof import("@/lib/use-kept-form")>()).useKeptForm
  ),
}));
vi.mock("@/app/[orgSlug]/training/lessons/actions", () => ({
  answerLessonAction: vi.fn(),
  loadCourseFileAction: vi.fn(),
  recordLevelAction: vi.fn(),
  saveLessonAction: vi.fn(),
  savePathAction: vi.fn(),
  withdrawLevelAction: vi.fn(),
  writeLessonTextAction: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(useKeptForm).mockReset();
});

function answered(state: object, pending = false) {
  vi.mocked(useKeptForm).mockReturnValue({
    form: {},
    pending,
    state,
  } as never);
}

const LESSON = {
  has_text: false,
  id: "one",
  number: 1,
  question_count: 0,
  updated_at: "2027-01-05T12:00:00.123456Z",
  title: "Made-up",
};
const PERSON: TrainingProgressPerson = {
  can_open_record: false,
  cells: [{ lesson_id: "one", level: null, may_give: ["seen"] }],
  left: 1,
  name: "Ada Lovelace",
  paths: [],
  user_id: "ada",
};
const PLACE = { account: "ada", departmentId: "met", orgSlug: "gaa" };
const NEW_VERSION = "2027-01-05T12:00:01.123456Z";

it.each([
  {
    field: "title",
    save: saveLessonAction,
    editor: (text: string, version: string) => (
      <LessonForm
        lesson={{ ...LESSON, title: text, updated_at: version }}
        place={PLACE}
      />
    ),
  },
  {
    field: "body",
    save: writeLessonTextAction,
    editor: (text: string, version: string) => (
      <LessonTextForm
        account={PLACE.account}
        lesson={{
          ...LESSON,
          body: text,
          department: { id: "met", name: "Met" },
          updated_at: version,
        }}
        orgSlug={PLACE.orgSlug}
      />
    ),
  },
  {
    field: "name",
    save: savePathAction,
    editor: (text: string, version: string) => (
      <PathForm
        course={{ lessons: [LESSON], people: [] }}
        path={{
          everyone: true,
          id: "path",
          lesson_ids: ["one"],
          member_ids: [],
          name: text,
          updated_at: version,
        }}
        place={PLACE}
      />
    ),
  },
])(
  "keeps the version with the $field and resets it after saving",
  async ({ editor, field, save }) => {
    const action = vi.mocked(save).mockReset();
    const { rerender } = render(editor("Original", LESSON.updated_at));
    const form = () =>
      screen.getByRole<HTMLFormElement>("form", { hidden: true });
    const input = () => form().elements.namedItem(field) as HTMLInputElement;
    const expectSubmission = async (
      count: number,
      text: string,
      version: string
    ) => {
      const message = `Saved ${count}.`;
      action.mockResolvedValueOnce({ message, status: "done" });
      fireEvent.submit(form());
      await waitFor(() => expect(action).toHaveBeenCalledTimes(count));
      const data = action.mock.calls[count - 1]?.[1];
      expect(data?.get(field)).toBe(text);
      expect(data?.get("updated_at")).toBe(version);
      await screen.findByText(message);
    };

    fireEvent.change(input(), { target: { value: "My draft" } });
    rerender(editor("Colleague’s edit", NEW_VERSION));
    await expectSubmission(1, "My draft", LESSON.updated_at);

    const savedVersion = "2027-01-05T12:00:02.123456Z";
    rerender(editor("Saved by me", savedVersion));
    expect(input()).toHaveValue("Saved by me");
    fireEvent.change(input(), { target: { value: "Second edit" } });
    await expectSubmission(2, "Second edit", savedVersion);

    // An untouched form follows both the fields and the version on refresh.
    const latestVersion = "2027-01-05T12:00:03.123456Z";
    rerender(editor("Newer still", latestVersion));
    await expectSubmission(3, "Newer still", latestVersion);

    fireEvent.change(input(), { target: { value: "Discard this draft" } });
    const resetVersion = "2027-01-05T12:00:04.123456Z";
    rerender(editor("Latest after reset", resetVersion));
    // A real reset: the event alone leaves the typed text where it is.
    act(() => form().reset());
    await expectSubmission(4, "Latest after reset", resetVersion);
  }
);

it.each(["lesson", "path"])(
  "opens a refused add-%s form in the server render",
  (kind) => {
    answered({ message: "Check the details.", status: "error" });
    render(
      kind === "lesson" ? (
        <LessonForm place={PLACE} />
      ) : (
        <PathForm course={{ lessons: [], people: [] }} place={PLACE} />
      )
    );
    expect(screen.getByRole("alert").closest("details")?.open).toBe(true);
  }
);

it("shows the answer after the last recordable level", () => {
  vi.mocked(useKeptForm).mockReturnValueOnce({
    form: {},
    pending: false,
    state: { message: "Recorded: Done alone.", status: "done" },
  } as never);
  answered({ message: "", status: "idle" });
  render(
    <PersonRow
      entries={[]}
      lessons={[LESSON]}
      orgSlug="gaa"
      person={{ ...PERSON, cells: [], left: 0 }}
      submissionId="fresh-form-id"
      summary="Ada"
      today="2027-01-05"
      trainers={[]}
    >
      {null}
    </PersonRow>
  );
  expect(screen.getByRole("status")).toHaveTextContent("Recorded: Done alone.");
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
});

it.each([
  ["idle", false],
  ["done", true],
  ["error", true],
])("a row with the state %s is open: %s", (status, open) => {
  answered({
    message: "Recorded: seen.",
    status,
    submissionId: status === "done" ? "next-id" : undefined,
  });
  render(
    <PersonRow
      entries={[]}
      lessons={[LESSON]}
      orgSlug="gaa"
      person={PERSON}
      submissionId="fresh-form-id"
      summary="Ada"
      today="2027-01-05"
      trainers={[]}
    >
      {null}
    </PersonRow>
  );
  expect(screen.getByRole("group").hasAttribute("open")).toBe(open);
  const form = screen.getByRole("form", {
    hidden: true,
    name: "Record a lesson for Ada Lovelace",
  });
  expect(new FormData(form as HTMLFormElement).get("submission_id")).toBe(
    status === "done" ? "next-id" : "fresh-form-id"
  );
});

it("marks what was chosen", () => {
  answered({ chosen: { Q1: 1 }, message: "0 of 1 right.", status: "done" });
  render(
    <LessonCheck
      lesson={{
        can_answer: true,
        id: "one",
        questions: [{ id: "Q1", options: ["No", "Yes"], question: "Made-up?" }],
        questions_version: "v1",
      }}
      orgSlug="gaa"
    />
  );
  expect(screen.getByLabelText("Yes")).toBeChecked();
  expect(screen.getByLabelText("No")).not.toBeChecked();
});

it.each(["ada", "other"])(
  "shows the typed text only to the same account (%s)",
  (account) => {
    answered({
      attempt: {
        account: "ada",
        fields: {
          body: "My typed lesson text",
          updated_at: "2027-01-05T12:00:00.000001Z",
        },
        members: [],
      },
      message: "Somebody else changed this. Refresh the page.",
      status: "error",
    });
    const { container } = render(
      <LessonTextForm
        account={account}
        lesson={{
          ...LESSON,
          body: "Saved text",
          department: { id: "met", name: "Met" },
        }}
        orgSlug="gaa"
      />
    );
    const same = account === "ada";
    // Open for the answer; what was typed is only for the person who typed it.
    expect(container.querySelector("details")?.open).toBe(true);
    expect(screen.getByRole("textbox", { hidden: true })).toHaveValue(
      same ? "My typed lesson text" : "Saved text"
    );
    const form = screen.getByRole("form", {
      hidden: true,
      name: "Text of Made-up",
    });
    expect(new FormData(form as HTMLFormElement).get("updated_at")).toBe(
      same ? "2027-01-05T12:00:00.000001Z" : LESSON.updated_at
    );
  }
);

const CHOOSE_AGAIN = /choose the same file again/u;
const FILE_LABEL = /Course file/u;

it("stops an oversized course file before sending the form", () => {
  const save = vi.mocked(loadCourseFileAction).mockClear();
  render(<CourseFileForm departmentId="met" orgSlug="gaa" />);
  const file = screen.getByLabelText(FILE_LABEL);
  const oversize = new File([" ".repeat(2_000_001)], "course.json");
  fireEvent.change(file, { target: { files: [oversize] } });
  expect(fireEvent.submit(screen.getByRole("form", { hidden: true }))).toBe(
    false
  );
  expect(save).not.toHaveBeenCalled();
  expect(
    screen.getByText("That file is too large. The limit is 2 MB.")
  ).toBeInTheDocument();
});

const REPORT = {
  added: [],
  checked: "a".repeat(64),
  changed: ["1. Made-up"],
  drafts: [],
  problems: [],
  questions: 0,
  saved: false,
  unchanged: 0,
};

it("offers to load only after a good check and renders the check for a plain form", () => {
  answered({ status: "idle", message: "" });
  const { rerender, unmount } = render(
    <CourseFileForm departmentId="met" orgSlug="gaa" />
  );
  const load = { hidden: true, name: "Load it" };
  expect(screen.queryByRole("button", load)).not.toBeInTheDocument();
  answered({
    report: { ...REPORT, checked: null, problems: ["Fix it."] },
    status: "error",
    message: "Repair the file first.",
  });
  rerender(<CourseFileForm departmentId="met" orgSlug="gaa" />);
  expect(screen.queryByRole("button", load)).not.toBeInTheDocument();
  answered({
    report: REPORT,
    newTitles: true,
    status: "idle",
    message: "The file is in order.",
  });
  // A plain post renders a fresh page with the checked title choice.
  unmount();
  render(<CourseFileForm departmentId="met" orgSlug="gaa" />);
  const form = screen.getByRole("form", {
    name: "Load a course file",
  }) as HTMLFormElement;
  expect(new FormData(form).get("checked")).toBe(REPORT.checked);
  expect(new FormData(form).get("new_titles")).toBe("on");
  expect(screen.getByRole("button", { name: "Load it" })).toBeInTheDocument();
  expect(screen.getByText(CHOOSE_AGAIN)).toBeInTheDocument();
});

it.each(["file", "title box"])(
  "requires a check again when the %s changes",
  (changed) => {
    answered({
      report: REPORT,
      status: "idle",
      message: "The file is in order.",
    });
    render(<CourseFileForm departmentId="met" orgSlug="gaa" />);
    if (changed === "file") {
      fireEvent.change(screen.getByLabelText(FILE_LABEL));
    } else {
      fireEvent.click(screen.getByRole("checkbox"));
    }
    expect(
      screen.queryByRole("button", { name: "Load it" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Check the file again before loading it.")
    ).toBeInTheDocument();
  }
);

it("clears only the changed question's mark and disables choices during marking", () => {
  const long = "Unbroken".repeat(35);
  const lesson = {
    can_answer: true,
    id: "one",
    questions: [
      { id: "Q1", options: [long, "First change"], question: long },
      {
        id: "Q2",
        options: ["Second yes", "Second no"],
        question: "Made-up again?",
      },
    ],
    questions_version: "v1",
  };
  const marked = {
    checked: {
      answers: [
        {
          question_id: "Q1",
          right: true,
          correct_index: 0,
          why: "First reason.",
        },
        {
          question_id: "Q2",
          right: true,
          correct_index: 0,
          why: "Second reason.",
        },
      ],
    },
    chosen: { Q1: 0, Q2: 0 },
    message: "2 of 2 right.",
    status: "done",
  };
  answered(marked);
  const { container, rerender } = render(
    <LessonCheck lesson={lesson} orgSlug="gaa" />
  );
  expect(container.querySelector("form")).toHaveClass(
    "[overflow-wrap:anywhere]"
  );
  expect(
    screen.getByRole("radio", { name: long }).parentElement?.lastElementChild
  ).toHaveClass("min-w-0");
  expect(screen.getByText("First reason.")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("First change"));
  expect(screen.queryByText("First reason.")).not.toBeInTheDocument();
  expect(screen.getByText("Second reason.")).toBeInTheDocument();
  answered(marked, true);
  rerender(<LessonCheck lesson={lesson} orgSlug="gaa" />);
  for (const group of screen.getAllByRole("group")) {
    for (const choice of within(group).getAllByRole("radio")) {
      expect(choice).toBeDisabled();
    }
  }
});
