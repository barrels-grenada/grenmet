import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  endLesson,
  endPath,
  loadCourse,
  recordLevel,
  saveLesson,
  savePath,
  writeLessonText,
} from "@/lib/hr-lessons";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  endCourseItemAction,
  recordLevelAction,
  saveLessonAction,
  savePathAction,
  writeLessonTextAction,
} from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "gaa", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-lessons", () => ({
  endLesson: vi.fn(async () => ({ ok: true, value: null })),
  endPath: vi.fn(async () => ({ ok: true, value: null })),
  loadCourse: vi.fn(),
  recordLevel: vi.fn(async () => ({ ok: true, value: null })),
  saveLesson: vi.fn(async () => ({ ok: true, value: null })),
  savePath: vi.fn(async () => ({ ok: true, value: null })),
  withdrawLevel: vi.fn(),
  writeLessonText: vi.fn(async () => ({ ok: true, value: null })),
}));

const ONE = "11111111-1111-4111-8111-111111111111";
const TWO = "22222222-2222-4222-8222-222222222222";
const PATH = "33333333-3333-4333-8333-333333333333";
const PERSON = "44444444-4444-4444-8444-444444444444";
const ELSEWHERE = "55555555-5555-4555-8555-555555555555";

function form(values: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    department_id: "met",
    org_slug: "gaa",
    ...values,
  })) {
    for (const item of [value].flat()) {
      data.append(name, item);
    }
  }
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadCourse).mockResolvedValue({
    ok: true,
    value: {
      can_remove: true,
      can_set: true,
      department: { id: "met", name: "Met" },
      departments: [],
      lessons: [
        {
          id: ONE,
          has_text: false,
          recording_url: null,
          link_url: null,
          minutes: null,
          number: 3,
          title: "Three",
        },
        {
          id: TWO,
          has_text: false,
          recording_url: null,
          link_url: null,
          minutes: null,
          number: 20,
          title: "Twenty",
        },
      ],
      paths: [
        {
          everyone: true,
          id: PATH,
          lesson_ids: [],
          member_ids: [],
          name: "Basics",
        },
      ],
      people: [],
    },
  });
});

describe("saving the course", () => {
  it("turns lesson numbers into the path in their order", async () => {
    const state = await savePathAction(
      SETUP_FORM_IDLE,
      form({
        for: "chosen",
        lessons: "20, 3",
        member_ids: [PERSON],
        name: "Observers",
      })
    );
    expect(state.status).toBe("done");
    expect(savePath).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({
        everyone: false,
        lesson_ids: [TWO, ONE],
        member_ids: [PERSON],
      }),
      undefined
    );
  });

  it("drops the ticked people when the path is for everybody", async () => {
    await savePathAction(
      SETUP_FORM_IDLE,
      form({
        for: "everyone",
        lessons: "3",
        member_ids: [PERSON],
        name: "Basics",
        path_id: PATH,
      })
    );
    expect(savePath).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ everyone: true, member_ids: [] }),
      PATH
    );
  });

  it("saves nothing when a lesson number is unknown", async () => {
    const state = await savePathAction(
      SETUP_FORM_IDLE,
      form({ for: "everyone", lessons: "3, 7", name: "Basics" })
    );
    expect(state.message).toContain("7");
    expect(savePath).not.toHaveBeenCalled();
  });

  it("refuses a lesson that is not in the course of this organisation", async () => {
    const state = await saveLessonAction(
      SETUP_FORM_IDLE,
      form({ lesson_id: ELSEWHERE, number: "1", title: "Changed" })
    );
    expect(state.status).toBe("error");
    expect(saveLesson).not.toHaveBeenCalled();
  });

  it("stores a lesson text with single line ends, only for a lesson of the course", async () => {
    await writeLessonTextAction(
      SETUP_FORM_IDLE,
      form({ body: "## Steps\r\n1. Open it.", lesson_id: ONE })
    );
    expect(writeLessonText).toHaveBeenCalledWith(
      "tok-1",
      ONE,
      "## Steps\n1. Open it."
    );
    const state = await writeLessonTextAction(
      SETUP_FORM_IDLE,
      form({ body: "Text", lesson_id: ELSEWHERE })
    );
    expect(state.status).toBe("error");
    expect(writeLessonText).toHaveBeenCalledTimes(1);
  });

  it("ends a lesson or a path only after the box is ticked", async () => {
    await endCourseItemAction(SETUP_FORM_IDLE, form({ item_id: ONE }));
    expect(endLesson).not.toHaveBeenCalled();
    await endCourseItemAction(
      SETUP_FORM_IDLE,
      form({ item_id: ONE, sure: "on" })
    );
    expect(endLesson).toHaveBeenCalledWith("tok-1", ONE);
    await endCourseItemAction(
      SETUP_FORM_IDLE,
      form({ item_id: PATH, sure: "on" })
    );
    expect(endPath).toHaveBeenCalledWith("tok-1", PATH);
    const state = await endCourseItemAction(
      SETUP_FORM_IDLE,
      form({ item_id: ELSEWHERE, sure: "on" })
    );
    expect(state.status).toBe("error");
  });
});

describe("recording a level", () => {
  const LEVEL = {
    lesson_id: ONE,
    level: "alone",
    taught_on: "2027-01-05",
    user_id: PERSON,
  };

  it("leaves the trainer to the API when nobody is named", async () => {
    const state = await recordLevelAction(SETUP_FORM_IDLE, form(LEVEL));
    expect(state).toEqual({ message: "Recorded: done alone.", status: "done" });
    expect(recordLevel).toHaveBeenCalledWith("tok-1", {
      ...LEVEL,
      trained_by: null,
    });
  });

  it("shows the API's own refusal", async () => {
    vi.mocked(recordLevel).mockResolvedValue({
      message: "You cannot record this level for this person",
      ok: false,
      reason: "refused",
    });
    const state = await recordLevelAction(SETUP_FORM_IDLE, form(LEVEL));
    expect(state).toEqual({
      message: "You cannot record this level for this person",
      status: "error",
    });
  });

  it("does not send a level that does not exist", async () => {
    const state = await recordLevelAction(
      SETUP_FORM_IDLE,
      form({ ...LEVEL, level: "expert" })
    );
    expect(state.status).toBe("error");
    expect(recordLevel).not.toHaveBeenCalled();
  });
});
