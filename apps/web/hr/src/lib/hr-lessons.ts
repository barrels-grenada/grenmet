import "server-only";
import type {
  TrainingCoursePublic,
  TrainingLessonDetail,
  TrainingProgressPublic,
} from "@barrelsgd/api-client";
import {
  hrCreateTrainingLesson,
  hrCreateTrainingLessonBodySchema,
  hrCreateTrainingLessonStatus201Schema,
  hrCreateTrainingLevel,
  hrCreateTrainingLevelBodySchema,
  hrCreateTrainingLevelStatus201Schema,
  hrCreateTrainingPath,
  hrCreateTrainingPathBodySchema,
  hrCreateTrainingPathStatus201Schema,
  hrGetTrainingCourse,
  hrGetTrainingCourseStatus200Schema,
  hrGetTrainingLesson,
  hrGetTrainingLessonStatus200Schema,
  hrGetTrainingProgress,
  hrGetTrainingProgressStatus200Schema,
  hrRemoveTrainingLesson,
  hrRemoveTrainingPath,
  hrUpdateTrainingLesson,
  hrUpdateTrainingLessonBodySchema,
  hrUpdateTrainingLessonStatus200Schema,
  hrUpdateTrainingPath,
  hrUpdateTrainingPathBodySchema,
  hrUpdateTrainingPathStatus200Schema,
  hrWithdrawTrainingLevel,
  hrWithdrawTrainingLevelBodySchema,
  hrWithdrawTrainingLevelStatus200Schema,
  hrWriteTrainingLessonText,
  hrWriteTrainingLessonTextBodySchema,
  hrWriteTrainingLessonTextStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

export const PROGRESS_PAGE_SIZE = 50;

const INVALID = { ok: false, reason: "invalid" } as const;

/** The lessons and paths of one department (`GET /hr/training-course`). */
export function loadCourse(
  accessToken: string,
  organisationId: string,
  departmentId?: string
): Promise<HrLoad<TrainingCoursePublic>> {
  const query = {
    department_id: departmentId || undefined,
    organisation_id: organisationId,
  };
  return loadHr("hr-training-course", accessToken, async (client) =>
    hrGetTrainingCourseStatus200Schema.parse(
      await hrGetTrainingCourse({ client, query }).unwrap()
    )
  );
}

/** One lesson with its text (`GET /hr/training-lessons/{lesson_id}`). */
export function loadLesson(
  accessToken: string,
  lessonId: string
): Promise<HrLoad<TrainingLessonDetail>> {
  const path = { lesson_id: lessonId };
  return loadHr("hr-training-lesson", accessToken, async (client) =>
    hrGetTrainingLessonStatus200Schema.parse(
      await hrGetTrainingLesson({ client, path }).unwrap()
    )
  );
}

/** How far people are (`GET /hr/training-progress`). The API decides who is in it. */
export function loadProgress(
  accessToken: string,
  organisationId: string,
  filters: {
    behindOnly?: boolean;
    departmentId?: string;
    ownOnly?: boolean;
    page?: number;
  } = {}
): Promise<HrLoad<TrainingProgressPublic>> {
  const query = {
    behind_only: filters.behindOnly || undefined,
    department_id: filters.departmentId || undefined,
    organisation_id: organisationId,
    own_only: filters.ownOnly || undefined,
    page: filters.page ?? 1,
    size: PROGRESS_PAGE_SIZE,
  };
  return loadHr("hr-training-progress", accessToken, async (client) =>
    hrGetTrainingProgressStatus200Schema.parse(
      await hrGetTrainingProgress({ client, query }).unwrap()
    )
  );
}

/** Add a lesson, or change the one with `lessonId`. */
export async function saveLesson(
  accessToken: string,
  input: unknown,
  lessonId?: string
): Promise<WriteOutcome<unknown>> {
  if (lessonId) {
    const parsed = hrUpdateTrainingLessonBodySchema.safeParse(input);
    if (!parsed.success) {
      return INVALID;
    }
    const path = { lesson_id: lessonId };
    return await sendHr(
      "hr-training-lesson-change",
      accessToken,
      async (client) =>
        hrUpdateTrainingLessonStatus200Schema.parse(
          await hrUpdateTrainingLesson({
            body: parsed.data,
            client,
            path,
          }).unwrap()
        )
    );
  }
  const parsed = hrCreateTrainingLessonBodySchema.safeParse(input);
  if (!parsed.success) {
    return INVALID;
  }
  return await sendHr("hr-training-lesson-add", accessToken, async (client) =>
    hrCreateTrainingLessonStatus201Schema.parse(
      await hrCreateTrainingLesson({ body: parsed.data, client }).unwrap()
    )
  );
}

export async function writeLessonText(
  accessToken: string,
  lessonId: string,
  body: string
): Promise<WriteOutcome<unknown>> {
  const parsed = hrWriteTrainingLessonTextBodySchema.safeParse({ body });
  if (!parsed.success) {
    return INVALID;
  }
  const path = { lesson_id: lessonId };
  return await sendHr("hr-training-lesson-text", accessToken, async (client) =>
    hrWriteTrainingLessonTextStatus200Schema.parse(
      await hrWriteTrainingLessonText({
        body: parsed.data,
        client,
        path,
      }).unwrap()
    )
  );
}

export function endLesson(
  accessToken: string,
  lessonId: string
): Promise<WriteOutcome<unknown>> {
  const path = { lesson_id: lessonId };
  return sendHr("hr-training-lesson-end", accessToken, (client) =>
    hrRemoveTrainingLesson({ client, path }).unwrap()
  );
}

/** Add a path, or replace the one with `pathId`. */
export async function savePath(
  accessToken: string,
  input: unknown,
  pathId?: string
): Promise<WriteOutcome<unknown>> {
  if (pathId) {
    const parsed = hrUpdateTrainingPathBodySchema.safeParse(input);
    if (!parsed.success) {
      return INVALID;
    }
    const path = { path_id: pathId };
    return await sendHr(
      "hr-training-path-change",
      accessToken,
      async (client) =>
        hrUpdateTrainingPathStatus200Schema.parse(
          await hrUpdateTrainingPath({
            body: parsed.data,
            client,
            path,
          }).unwrap()
        )
    );
  }
  const parsed = hrCreateTrainingPathBodySchema.safeParse(input);
  if (!parsed.success) {
    return INVALID;
  }
  return await sendHr("hr-training-path-add", accessToken, async (client) =>
    hrCreateTrainingPathStatus201Schema.parse(
      await hrCreateTrainingPath({ body: parsed.data, client }).unwrap()
    )
  );
}

export function endPath(
  accessToken: string,
  pathId: string
): Promise<WriteOutcome<unknown>> {
  const path = { path_id: pathId };
  return sendHr("hr-training-path-end", accessToken, (client) =>
    hrRemoveTrainingPath({ client, path }).unwrap()
  );
}

/** Record how far a colleague came. The API decides who may record which level. */
export async function recordLevel(
  accessToken: string,
  input: unknown
): Promise<WriteOutcome<unknown>> {
  const parsed = hrCreateTrainingLevelBodySchema.safeParse(input);
  if (!parsed.success) {
    return INVALID;
  }
  return await sendHr("hr-training-level-record", accessToken, async (client) =>
    hrCreateTrainingLevelStatus201Schema.parse(
      await hrCreateTrainingLevel({ body: parsed.data, client }).unwrap()
    )
  );
}

export async function withdrawLevel(
  accessToken: string,
  entryId: string,
  reason: string
): Promise<WriteOutcome<unknown>> {
  const parsed = hrWithdrawTrainingLevelBodySchema.safeParse({ reason });
  if (!parsed.success) {
    return INVALID;
  }
  const path = { entry_id: entryId };
  return await sendHr(
    "hr-training-level-withdraw",
    accessToken,
    async (client) =>
      hrWithdrawTrainingLevelStatus200Schema.parse(
        await hrWithdrawTrainingLevel({
          body: parsed.data,
          client,
          path,
        }).unwrap()
      )
  );
}
