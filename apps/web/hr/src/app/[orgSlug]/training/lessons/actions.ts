"use server";

import type { TrainingCoursePublic } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { formText } from "@/lib/form-text";
import {
  endLesson,
  endPath,
  loadCourse,
  recordLevel,
  saveLesson,
  savePath,
  withdrawLevel,
  writeLessonText,
} from "@/lib/hr-lessons";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { isLevel, LESSON_LEVEL, lessonsByNumber } from "@/lib/lesson-level";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { isUuid } from "@/lib/page-query";
import { requireSession } from "@/lib/session";
import type { SetupFormState } from "@/lib/setup-form-state";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const NO_ACCESS = "You cannot change lessons in this organisation.";

const failed = (message: string): SetupFormState => ({
  message,
  status: "error",
});

async function openOrganisation(orgSlug: string) {
  const session = await requireSession(`/${orgSlug}/training/lessons`);
  const access = await resolveOrganisationAccess(session.accessToken, orgSlug);
  return access.state === "granted"
    ? { accessToken: session.accessToken, organisation: access.organisation }
    : null;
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

type OpenCourse =
  | {
      accessToken: string;
      course: TrainingCoursePublic;
      organisationId: string;
    }
  | { problem: SetupFormState };

/**
 * The course the form was shown for. The API decides in the lesson's own
 * organisation, so an id from another one is refused here by not being in it.
 */
async function openCourse(data: FormData): Promise<OpenCourse> {
  const open = await openOrganisation(formText(data, "org_slug"));
  if (!open) {
    return { problem: failed(NO_ACCESS) };
  }
  const load = await loadCourse(
    open.accessToken,
    open.organisation.id,
    formText(data, "department_id")
  );
  if (!load.ok) {
    return {
      problem: failed(
        load.reason === "not-granted"
          ? NO_ACCESS
          : "We could not check the lessons just now. Try again."
      ),
    };
  }
  return {
    accessToken: open.accessToken,
    course: load.value,
    organisationId: open.organisation.id,
  };
}

const wholeNumber = (text: string): number | null =>
  text ? Number(text) : null;

export async function saveLessonAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const open = await openCourse(data);
  if ("problem" in open) {
    return open.problem;
  }
  const lessonId = formText(data, "lesson_id");
  if (lessonId && !open.course.lessons.some((item) => item.id === lessonId)) {
    return failed("This lesson is no longer there. Refresh the page.");
  }
  const title = formText(data, "title");
  const outcome = await saveLesson(
    open.accessToken,
    {
      department_id: formText(data, "department_id"),
      link_url: formText(data, "link_url") || null,
      minutes: wholeNumber(formText(data, "minutes")),
      number: wholeNumber(formText(data, "number")),
      organisation_id: open.organisationId,
      recording_url: formText(data, "recording_url") || null,
      title,
    },
    lessonId || undefined
  );
  return finish(
    formText(data, "org_slug"),
    outcome,
    "lesson",
    `${title} is saved.`
  );
}

export async function writeLessonTextAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const open = await openCourse(data);
  if ("problem" in open) {
    return open.problem;
  }
  const lessonId = formText(data, "lesson_id");
  if (!open.course.lessons.some((item) => item.id === lessonId)) {
    return failed("This lesson is no longer there. Copy your text first.");
  }
  return finish(
    formText(data, "org_slug"),
    // A form sends every line end as two characters; one is stored and counted.
    await writeLessonText(
      open.accessToken,
      lessonId,
      formText(data, "body").replaceAll("\r\n", "\n")
    ),
    "lesson",
    "The text is saved."
  );
}

export async function savePathAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const open = await openCourse(data);
  if ("problem" in open) {
    return open.problem;
  }
  const pathId = formText(data, "path_id");
  if (pathId && !open.course.paths.some((item) => item.id === pathId)) {
    return failed("This path is no longer there. Refresh the page.");
  }
  const { ids, wrong } = lessonsByNumber(
    formText(data, "lessons"),
    open.course.lessons
  );
  if (wrong.length > 0) {
    return failed(
      `Check these lesson numbers: ${wrong.join(", ")}. Each must be in the list above, once.`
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
    },
    pathId || undefined
  );
  return finish(
    formText(data, "org_slug"),
    outcome,
    "path",
    `${name} is saved.`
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
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const open = await openOrganisation(orgSlug);
  if (!open) {
    return failed(NO_ACCESS);
  }
  const level = formText(data, "level");
  const lessonId = formText(data, "lesson_id");
  const taughtOn = formText(data, "taught_on");
  if (!(isLevel(level) && isUuid(lessonId) && DAY.test(taughtOn))) {
    return failed("Choose the lesson, the level and the day.");
  }
  const outcome = await recordLevel(open.accessToken, {
    lesson_id: lessonId,
    level,
    taught_on: taughtOn,
    trained_by: formText(data, "trained_by") || null,
    user_id: formText(data, "user_id"),
  });
  return finish(
    orgSlug,
    outcome,
    "level",
    `Recorded: ${LESSON_LEVEL[level].label.toLowerCase()}.`
  );
}

export async function withdrawLevelAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const orgSlug = formText(data, "org_slug");
  const entryId = formText(data, "entry_id");
  const open = await openOrganisation(orgSlug);
  if (!(open && isUuid(entryId))) {
    return failed(NO_ACCESS);
  }
  const reason = formText(data, "reason");
  if (reason.length < 5) {
    return failed("Give a reason of at least five characters.");
  }
  return finish(
    orgSlug,
    await withdrawLevel(open.accessToken, entryId, reason),
    "level",
    "Withdrawn. The level before it counts again."
  );
}
