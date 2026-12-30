"use server";

import type { TrainingCoursePublic } from "@barrelsgd/api-client";
import { trainingLessonChangeSchema } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { formText } from "@/lib/form-text";
import {
  answerLesson,
  endLesson,
  endPath,
  loadCourse,
  loadCourseFile,
  recordLevel,
  saveLesson,
  savePath,
  withdrawLevel,
  writeLessonText,
} from "@/lib/hr-lessons";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import type {
  CheckState,
  CourseEditState,
  CourseFileState,
  RecordLevelState,
} from "@/lib/lesson-check-state";
import {
  ANSWER_PREFIX,
  COURSE_FILE_LIMIT_BYTES,
  COURSE_FILE_TOO_LARGE,
} from "@/lib/lesson-check-state";
import { isLevel, LESSON_LEVEL, lessonsByNumber } from "@/lib/lesson-level";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { requirePageSession } from "@/lib/page-session";
import type { SetupFormState } from "@/lib/setup-form-state";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const NO_ACCESS = "You cannot change lessons in this organisation.";

// The API's own rule for an address, checked first to name the field.
const LINKS = [
  {
    label: "Where more can be read",
    name: "link_url",
    schema: trainingLessonChangeSchema.shape.link_url,
  },
  {
    label: "Recording",
    name: "recording_url",
    schema: trainingLessonChangeSchema.shape.recording_url,
  },
] as const;

const failed = (message: string): SetupFormState => ({
  message,
  status: "error",
});

async function openOrganisation(data: FormData, denied = NO_ACCESS) {
  const orgSlug = formText(data, "org_slug");
  const { refusal, session } = await requirePageSession(
    `/${orgSlug}/training/lessons`,
    data
  );
  if (refusal) {
    return { problem: failed(refusal) };
  }
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  return access.state === "granted"
    ? {
        account: session.userId,
        accessToken: session.accessToken,
        organisation: access.organisation,
      }
    : { account: session.userId, problem: failed(denied) };
}

/** My training shows the levels and the lessons too. */
function finish(
  orgSlug: string,
  outcome: WriteOutcome<unknown>,
  noun: string,
  done: string
): SetupFormState {
  if (!outcome.ok) {
    return failed(writeFailureMessage(outcome, noun));
  }
  revalidatePath(`/${orgSlug}/training`, "layout");
  revalidatePath(`/${orgSlug}/me/training`);
  return { message: done, status: "done" };
}

/** What the API answers a stale version; a number or name that is taken is a 409 too. */
const CHANGED_SINCE = "Somebody else changed this.";

function finishEdit(
  orgSlug: string,
  outcome: WriteOutcome<unknown>,
  noun: string,
  done: string
): SetupFormState {
  if (
    !outcome.ok &&
    outcome.reason === "refused" &&
    outcome.message.startsWith(CHANGED_SINCE)
  ) {
    return failed(
      `${CHANGED_SINCE} What you typed is still here. Copy it before you refresh the page.`
    );
  }
  return finish(orgSlug, outcome, noun, done);
}

type OpenCourse =
  | {
      account: string;
      accessToken: string;
      course: TrainingCoursePublic;
      organisationId: string;
    }
  | { account?: string; problem: SetupFormState };

/**
 * The course the form was shown for. The API decides in the lesson's own
 * organisation, so an id from another one is refused here by not being in it.
 */
async function openCourse(data: FormData): Promise<OpenCourse> {
  const open = await openOrganisation(data);
  if (open.problem) {
    return { account: open.account, problem: open.problem };
  }
  const load = await loadCourse(
    open.accessToken,
    open.organisation.id,
    formText(data, "department_id")
  );
  if (!load.ok) {
    return {
      account: open.account,
      problem: failed(
        load.reason === "not-granted"
          ? NO_ACCESS
          : "We could not check the lessons just now. Try again."
      ),
    };
  }
  return {
    account: open.account,
    accessToken: open.accessToken,
    course: load.value,
    organisationId: open.organisation.id,
  };
}

const wholeNumber = (text: string): number | null =>
  text ? Number(text) : null;

function keepAttempt(
  state: SetupFormState,
  data: FormData,
  account: string | undefined,
  names: string[]
): CourseEditState {
  if (!account || state.status !== "error") {
    return state;
  }
  const fields = Object.fromEntries(
    names.map((name) => {
      const raw = data.get(name);
      return [
        name,
        typeof raw === "string" ? raw.replaceAll("\r\n", "\n") : "",
      ];
    })
  );
  return {
    ...state,
    attempt: {
      account,
      fields,
      members: data.getAll("member_ids").map(String),
    },
  };
}

export async function saveLessonAction(
  _previous: CourseEditState,
  data: FormData
): Promise<CourseEditState> {
  const open = await openCourse(data);
  const keep = (state: SetupFormState) =>
    keepAttempt(state, data, open.account, [
      "title",
      "number",
      "minutes",
      "link_url",
      "recording_url",
      "updated_at",
    ]);
  if ("problem" in open) {
    return keep(open.problem);
  }
  const lessonId = formText(data, "lesson_id");
  if (lessonId && !open.course.lessons.some((item) => item.id === lessonId)) {
    return keep(failed("This lesson is no longer there. Refresh the page."));
  }
  const wrongLink = LINKS.find(({ name, schema }) => {
    const address = formText(data, name);
    return address && !schema.safeParse(address).success;
  });
  if (wrongLink) {
    return keep(
      failed(
        `${wrongLink.label}: write the whole address, starting with https://.`
      )
    );
  }
  const title = formText(data, "title");
  const outcome = await saveLesson(
    open.accessToken,
    {
      department_id: formText(data, "department_id"),
      link_url: formText(data, "link_url") || null,
      minutes: wholeNumber(formText(data, "minutes")),
      // Only for a new lesson: a course file finds a lesson by its number.
      number: lessonId ? undefined : wholeNumber(formText(data, "number")),
      organisation_id: open.organisationId,
      updated_at: lessonId ? formText(data, "updated_at") : undefined,
      recording_url: formText(data, "recording_url") || null,
      title,
    },
    lessonId || undefined
  );
  return keep(
    finishEdit(
      formText(data, "org_slug"),
      outcome,
      "lesson",
      `${title} is saved.`
    )
  );
}

export async function writeLessonTextAction(
  _previous: CourseEditState,
  data: FormData
): Promise<CourseEditState> {
  const open = await openCourse(data);
  const keep = (state: SetupFormState) =>
    keepAttempt(state, data, open.account, ["body", "updated_at"]);
  if ("problem" in open) {
    return keep(open.problem);
  }
  const lessonId = formText(data, "lesson_id");
  if (!open.course.lessons.some((item) => item.id === lessonId)) {
    return keep(
      failed("This lesson is no longer there. Copy your text first.")
    );
  }
  return keep(
    finishEdit(
      formText(data, "org_slug"),
      // A form sends every line end as two characters; one is stored and counted.
      await writeLessonText(
        open.accessToken,
        lessonId,
        formText(data, "body").replaceAll("\r\n", "\n"),
        formText(data, "updated_at")
      ),
      "lesson",
      "The text is saved."
    )
  );
}

export async function answerLessonAction(
  _previous: CheckState,
  data: FormData
): Promise<CheckState> {
  const orgSlug = formText(data, "org_slug");
  const lessonId = formText(data, "lesson_id");
  const denied = "You cannot open lessons in this organisation.";
  const open = await openOrganisation(data, denied);
  if (open.problem) {
    return open.problem;
  }
  if (!isUuid(lessonId)) {
    return failed(denied);
  }
  const answers = [...data.keys()]
    .filter((name) => name.startsWith(ANSWER_PREFIX))
    .map((name) => ({
      option: Number(formText(data, name)),
      question_id: name.slice(ANSWER_PREFIX.length),
    }));
  const outcome = await answerLesson(open.accessToken, lessonId, {
    answers,
    organisation_id: open.organisation.id,
    questions_version: formText(data, "questions_version"),
  });
  const chosen = Object.fromEntries(
    answers.map((answer) => [answer.question_id, answer.option])
  );
  if (!outcome.ok) {
    return {
      ...failed(
        outcome.reason === "invalid"
          ? "Answer every question first."
          : writeFailureMessage(outcome, "answer")
      ),
      chosen,
    };
  }
  const { correct, total } = outcome.value.result;
  return {
    ...finish(orgSlug, outcome, "answer", `${correct} of ${total} right.`),
    checked: outcome.value,
    chosen,
  };
}

async function readCourseFile(
  data: FormData
): Promise<{ content: Record<string, unknown> } | { problem: string }> {
  const file = data.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { problem: "Choose a course file." };
  }
  if (file.size > COURSE_FILE_LIMIT_BYTES) {
    return { problem: COURSE_FILE_TOO_LARGE };
  }
  try {
    const content: unknown = JSON.parse(await file.text());
    if (content && typeof content === "object" && !Array.isArray(content)) {
      return { content: content as Record<string, unknown> };
    }
  } catch {
    // Not JSON: the same answer as JSON of another shape.
  }
  return { problem: "This is not a course file. It must be a JSON file." };
}

export async function loadCourseFileAction(
  _previous: CourseFileState,
  data: FormData
): Promise<CourseFileState> {
  const orgSlug = formText(data, "org_slug");
  const open = await openOrganisation(data);
  if (open.problem) {
    return open.problem;
  }
  const newTitles = formText(data, "new_titles") === "on";
  const file = await readCourseFile(data);
  if ("problem" in file) {
    return { ...failed(file.problem), newTitles };
  }
  const save = formText(data, "intent") === "save";
  const checked = formText(data, "checked");
  const outcome = await loadCourseFile(open.accessToken, {
    checked: save ? checked || null : undefined,
    department_id: formText(data, "department_id"),
    lessons: file.content.lessons,
    new_titles: newTitles,
    organisation_id: open.organisation.id,
    questions: file.content.questions,
    save,
  });
  if (!outcome.ok) {
    if ("status" in outcome && outcome.status === 413) {
      return { ...failed(COURSE_FILE_TOO_LARGE), newTitles };
    }
    return {
      ...failed(
        "wrong" in outcome
          ? `Nothing is loaded. ${outcome.wrong.join(" ")}`
          : writeFailureMessage(outcome, "course file")
      ),
      newTitles,
    };
  }
  const report = outcome.value;
  if (report.problems.length > 0) {
    return {
      ...failed("Nothing is loaded. Repair the file first."),
      newTitles,
      report,
    };
  }
  return report.saved
    ? {
        ...finish(orgSlug, outcome, "course file", "The file is loaded."),
        report,
      }
    : {
        message: "The file is in order. Nothing is loaded yet.",
        newTitles,
        report,
        status: "idle",
      };
}

export async function savePathAction(
  _previous: CourseEditState,
  data: FormData
): Promise<CourseEditState> {
  const open = await openCourse(data);
  const keep = (state: SetupFormState) =>
    keepAttempt(state, data, open.account, [
      "name",
      "lessons",
      "for",
      "updated_at",
    ]);
  if ("problem" in open) {
    return keep(open.problem);
  }
  const pathId = formText(data, "path_id");
  if (pathId && !open.course.paths.some((item) => item.id === pathId)) {
    return keep(failed("This path is no longer there. Refresh the page."));
  }
  const { ids, wrong } = lessonsByNumber(
    formText(data, "lessons"),
    open.course.lessons
  );
  if (wrong.length > 0) {
    return keep(
      failed(
        `Check these lesson numbers: ${wrong.join(", ")}. Each must be in the list above, once.`
      )
    );
  }
  const everyone = formText(data, "for") === "everyone";
  const name = formText(data, "name");
  const outcome = await savePath(
    open.accessToken,
    {
      department_id: formText(data, "department_id"),
      everyone,
      lesson_ids: ids,
      member_ids: everyone ? [] : data.getAll("member_ids").map(String),
      name,
      organisation_id: open.organisationId,
      updated_at: pathId ? formText(data, "updated_at") : undefined,
    },
    pathId || undefined
  );
  return keep(
    finishEdit(formText(data, "org_slug"), outcome, "path", `${name} is saved.`)
  );
}

export async function endCourseItemAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const open = await openCourse(data);
  if ("problem" in open) {
    return open.problem;
  }
  if (!formText(data, "sure")) {
    return failed("Tick the box to end it.");
  }
  const id = formText(data, "item_id");
  const orgSlug = formText(data, "org_slug");
  if (open.course.lessons.some((item) => item.id === id)) {
    return finish(
      orgSlug,
      await endLesson(open.accessToken, id),
      "lesson",
      "The lesson is taken off every path."
    );
  }
  if (open.course.paths.some((item) => item.id === id)) {
    return finish(
      orgSlug,
      await endPath(open.accessToken, id),
      "path",
      "The path is ended."
    );
  }
  return failed("It is no longer there. Refresh the page.");
}

export async function recordLevelAction(
  _previous: RecordLevelState,
  data: FormData
): Promise<RecordLevelState> {
  const orgSlug = formText(data, "org_slug");
  const open = await openOrganisation(data);
  if (open.problem) {
    return open.problem;
  }
  const level = formText(data, "level");
  const lessonId = formText(data, "lesson_id");
  const submissionId = formText(data, "submission_id");
  const taughtOn = formText(data, "taught_on");
  if (
    !(
      isLevel(level) &&
      isUuid(lessonId) &&
      DAY.test(taughtOn) &&
      isUuid(submissionId)
    )
  ) {
    return failed("Choose the lesson, the level and the day.");
  }
  const outcome = await recordLevel(open.accessToken, {
    lesson_id: lessonId,
    level,
    organisation_id: open.organisation.id,
    submission_id: submissionId,
    taught_on: taughtOn,
    trained_by: formText(data, "trained_by") || null,
    user_id: formText(data, "user_id"),
  });
  return {
    ...finish(
      orgSlug,
      outcome,
      "level",
      `Recorded: ${LESSON_LEVEL[level].label.toLowerCase()}.`
    ),
    submissionId: outcome.ok ? crypto.randomUUID() : submissionId,
  };
}

export async function withdrawLevelAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const entryId = formText(data, "entry_id");
  const open = await openOrganisation(data);
  if (open.problem) {
    return open.problem;
  }
  if (!isUuid(entryId)) {
    return failed(NO_ACCESS);
  }
  const reason = formText(data, "reason");
  if (reason.length < 5) {
    return failed("Give a reason of at least five characters.");
  }
  return finish(
    orgSlug,
    await withdrawLevel(open.accessToken, entryId, {
      organisation_id: open.organisation.id,
      reason,
    }),
    "level",
    "Withdrawn."
  );
}
