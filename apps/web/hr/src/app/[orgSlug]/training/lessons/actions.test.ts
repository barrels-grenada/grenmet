import { beforeEach, describe, expect, it, vi } from "vitest";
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
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  answerLessonAction,
  endCourseItemAction,
  loadCourseFileAction,
  recordLevelAction,
  saveLessonAction,
  savePathAction,
  withdrawLevelAction,
  writeLessonTextAction,
} from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "lesson" }),
}));
vi.mock("@/lib/session", () => {
  const session = {
    accessToken: "tok-1",
    email: "ada@example.com",
    name: "Ada",
    userId: "ada",
  };
  return {
    getSession: vi.fn(async () => session),
    requireSession: vi.fn(async () => session),
  };
});
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(async () => ({
    organisation: { id: "gaa", slug: "gaa" },
    state: "granted",
  })),
}));
vi.mock("@/lib/hr-lessons", () => ({
  answerLesson: vi.fn(),
  loadCourseFile: vi.fn(),
  endLesson: vi.fn(async () => ({ ok: true, value: null })),
  endPath: vi.fn(async () => ({ ok: true, value: null })),
  loadCourse: vi.fn(),
  recordLevel: vi.fn(async () => ({ ok: true, value: null })),
  saveLesson: vi.fn(async () => ({ ok: true, value: null })),
  savePath: vi.fn(async () => ({ ok: true, value: null })),
  withdrawLevel: vi.fn(async () => ({ ok: true, value: null })),
  writeLessonText: vi.fn(async () => ({ ok: true, value: null })),
}));

const ONE = "11111111-1111-4111-8111-111111111111";
const TWO = "22222222-2222-4222-8222-222222222222";
const PATH = "33333333-3333-4333-8333-333333333333";
const PERSON = "44444444-4444-4444-8444-444444444444";
const UUID_PATTERN = /^[0-9a-f-]{36}$/u;
const SHOWN = "2027-01-05T12:00:00.000001Z";
const ELSEWHERE = "55555555-5555-4555-8555-555555555555";

function form(values: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    department_id: "met",
    org_slug: "gaa",
    page_account: "ada",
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
      next_number: 21,
      department: { id: "met", name: "Met" },
      departments: [],
      lessons: [
        {
          id: ONE,
          has_text: false,
          question_count: 0,
          updated_at: "2027-01-05T12:00:00.123456Z",
          recording_url: null,
          link_url: null,
          minutes: null,
          number: 3,
          title: "Three",
        },
        {
          id: TWO,
          has_text: false,
          question_count: 0,
          updated_at: "2027-01-05T12:00:00.123456Z",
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
          updated_at: "2027-01-05T12:00:00.123456Z",
        },
      ],
      people: [],
    },
  });
});

describe("saving the course", () => {
  it("refuses another account's form before reading the organisation", async () => {
    const state = await saveLessonAction(
      SETUP_FORM_IDLE,
      form({ page_account: "previous-account", title: "One" })
    );
    expect(state.status).toBe("error");
    expect(state.message).toContain("Ada is signed in now");
    expect(resolveOrganisationAccess).not.toHaveBeenCalled();
    expect(saveLesson).not.toHaveBeenCalled();
  });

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
        updated_at: SHOWN,
      })
    );
    expect(savePath).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({
        everyone: true,
        member_ids: [],
        updated_at: SHOWN,
      }),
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

  it("gives a number to a new lesson only", async () => {
    await saveLessonAction(
      SETUP_FORM_IDLE,
      form({ number: "21", title: "New" })
    );
    expect(saveLesson).toHaveBeenLastCalledWith(
      "tok-1",
      expect.objectContaining({ number: 21, title: "New" }),
      undefined
    );
    await saveLessonAction(
      SETUP_FORM_IDLE,
      form({ lesson_id: ONE, number: "9", title: "Changed", updated_at: SHOWN })
    );
    expect(saveLesson).toHaveBeenLastCalledWith(
      "tok-1",
      expect.objectContaining({
        number: undefined,
        title: "Changed",
        updated_at: SHOWN,
      }),
      ONE
    );
  });

  it("names the address that is not an https one", async () => {
    const state = await saveLessonAction(
      SETUP_FORM_IDLE,
      form({ number: "3", recording_url: "http://example.org/3", title: "New" })
    );
    expect(state).toMatchObject({
      message: "Recording: write the whole address, starting with https://.",
      status: "error",
    });
    expect(saveLesson).not.toHaveBeenCalled();
  });

  it("stores a lesson text with single line ends, only for a lesson of the course", async () => {
    await writeLessonTextAction(
      SETUP_FORM_IDLE,
      form({
        body: "## Steps\r\n1. Open it.",
        lesson_id: ONE,
        updated_at: SHOWN,
      })
    );
    expect(writeLessonText).toHaveBeenCalledWith(
      "tok-1",
      ONE,
      "## Steps\n1. Open it.",
      SHOWN
    );
    const state = await writeLessonTextAction(
      SETUP_FORM_IDLE,
      form({ body: "Text", lesson_id: ELSEWHERE })
    );
    expect(state.status).toBe("error");
    expect(writeLessonText).toHaveBeenCalledTimes(1);
  });

  it("keeps the attempted text and old timestamp only for the account that sent them", async () => {
    vi.mocked(writeLessonText).mockResolvedValueOnce({
      message: "Somebody else changed this. Refresh the page.",
      ok: false,
      reason: "refused",
    });
    const data = {
      body: "  ## My words\r\n",
      lesson_id: ONE,
      updated_at: SHOWN,
    };
    const state = await writeLessonTextAction(SETUP_FORM_IDLE, form(data));
    expect(state).toMatchObject({
      attempt: {
        account: "ada",
        fields: { body: "  ## My words\n", updated_at: SHOWN },
      },
      message:
        "Somebody else changed this. What you typed is still here. Copy it before you refresh the page.",
      status: "error",
    });
    const refused = await writeLessonTextAction(
      SETUP_FORM_IDLE,
      form({ ...data, page_account: "other" })
    );
    expect(refused.attempt).toBeUndefined();
    expect(writeLessonText).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      action: saveLessonAction,
      api: saveLesson,
      data: form({ lesson_id: ONE, title: "My title", updated_at: SHOWN }),
    },
    {
      action: savePathAction,
      api: savePath,
      data: form({ name: "My path", path_id: PATH, updated_at: SHOWN }),
    },
  ])(
    "keeps attempted fields and tells the editor to copy them on conflict",
    async ({ action, api, data }) => {
      vi.mocked(api).mockResolvedValueOnce({
        message: "Somebody else changed this. Refresh the page.",
        ok: false,
        reason: "refused",
      });
      const state = await action(SETUP_FORM_IDLE, data);
      expect(state).toMatchObject({
        attempt: { fields: { updated_at: SHOWN } },
        message:
          "Somebody else changed this. What you typed is still here. Copy it before you refresh the page.",
        status: "error",
      });
    }
  );

  it("says what is wrong when only the name is taken", async () => {
    const message = "Another path of this department has this name";
    vi.mocked(savePath).mockResolvedValueOnce({
      message,
      ok: false,
      reason: "refused",
    });
    const state = await savePathAction(
      SETUP_FORM_IDLE,
      form({ name: "My path", path_id: PATH, updated_at: SHOWN })
    );
    expect(state.message).toContain(message);
    expect(state.message).not.toContain("Somebody else");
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

describe("answering the questions", () => {
  it("sends each chosen option and gives the answers back", async () => {
    const checked = {
      answers: [],
      result: {
        correct: 1,
        taken_at: "2027-01-05T12:00:00Z",
        total: 2,
        questions_changed: false,
        tries: 1,
      },
    };
    vi.mocked(answerLesson).mockResolvedValue({ ok: true, value: checked });
    const state = await answerLessonAction(
      SETUP_FORM_IDLE,
      form({
        "answer:L01-Q1": "0",
        "answer:L01-Q2": "2",
        questions_version: "v1",
        lesson_id: ONE,
      })
    );
    expect(answerLesson).toHaveBeenCalledWith("tok-1", ONE, {
      answers: [
        { option: 0, question_id: "L01-Q1" },
        { option: 2, question_id: "L01-Q2" },
      ],
      organisation_id: "gaa",
      questions_version: "v1",
    });
    expect(state).toEqual({
      checked,
      chosen: { "L01-Q1": 0, "L01-Q2": 2 },
      message: "1 of 2 right.",
      status: "done",
    });
  });
});

describe("loading a course file", () => {
  const REPORT = {
    added: ["1. Made-up"],
    checked: "a".repeat(64),
    changed: [],
    drafts: [],
    problems: [],
    questions: 0,
    saved: false,
    unchanged: 0,
  };
  const file = (text: string) => new File([text], "course.json");
  const send = (
    content: File,
    intent: string,
    more: Record<string, string> = {}
  ) => {
    const data = form({ intent, ...more });
    data.set("file", content);
    return loadCourseFileAction(SETUP_FORM_IDLE, data);
  };

  it("only looks first, and loads for this department", async () => {
    vi.mocked(loadCourseFile).mockResolvedValue({ ok: true, value: REPORT });
    const lessons = [{ number: 1, title: "Made-up" }];
    const content = JSON.stringify({ department_id: "other", lessons });
    const looked = await send(file(content), "check");
    expect(loadCourseFile).toHaveBeenLastCalledWith("tok-1", {
      checked: undefined,
      department_id: "met",
      lessons,
      new_titles: false,
      organisation_id: "gaa",
      questions: undefined,
      save: false,
    });
    expect(looked.status).toBe("idle");
    expect(looked.report).toEqual(REPORT);
    vi.mocked(loadCourseFile).mockResolvedValue({
      ok: true,
      value: { ...REPORT, saved: true },
    });
    const saved = await send(file(content), "save", {
      checked: REPORT.checked,
    });
    expect(saved.status).toBe("done");
    expect(loadCourseFile).toHaveBeenLastCalledWith(
      "tok-1",
      expect.objectContaining({
        checked: REPORT.checked,
        new_titles: false,
        save: true,
      })
    );
  });

  it("shows what to repair", async () => {
    vi.mocked(loadCourseFile).mockResolvedValue({
      ok: true,
      value: {
        ...REPORT,
        checked: null,
        problems: ["Lesson 1 is in the file twice."],
      },
    });
    const state = await send(file("{}"), "check");
    expect(state.status).toBe("error");
    expect(state.report?.problems).toHaveLength(1);
  });

  it("gives the same size message for an oversized file and an API 413", async () => {
    const oversized = await send(file(" ".repeat(2_000_001)), "check");
    expect(loadCourseFile).not.toHaveBeenCalled();
    vi.mocked(loadCourseFile).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
      status: 413,
    });
    const rejected = await send(file("{}"), "check");
    for (const state of [oversized, rejected]) {
      expect(state).toMatchObject({
        message: "That file is too large. The limit is 2 MB.",
        status: "error",
      });
    }
  });

  it.each(["not json", "[]", ""])("refuses %j", async (content) => {
    const state = await send(file(content), "save");
    expect(state.status).toBe("error");
    expect(loadCourseFile).not.toHaveBeenCalled();
  });
});

describe("recording a level", () => {
  const LEVEL = {
    lesson_id: ONE,
    level: "alone",
    submission_id: ELSEWHERE,
    taught_on: "2027-01-05",
    user_id: PERSON,
  };

  it("leaves the trainer to the API when nobody is named", async () => {
    const state = await recordLevelAction(SETUP_FORM_IDLE, form(LEVEL));
    expect(state).toMatchObject({
      message: "Recorded: done alone.",
      status: "done",
    });
    expect(state.submissionId).toMatch(UUID_PATTERN);
    expect(state.submissionId).not.toBe(LEVEL.submission_id);
    expect(recordLevel).toHaveBeenCalledWith("tok-1", {
      ...LEVEL,
      organisation_id: "gaa",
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
      submissionId: LEVEL.submission_id,
    });
  });

  it("withdraws only in the organisation of the page", async () => {
    const state = await withdrawLevelAction(
      SETUP_FORM_IDLE,
      form({ entry_id: TWO, reason: "Wrong person" })
    );
    expect(state.message).toBe("Withdrawn.");
    expect(withdrawLevel).toHaveBeenCalledWith("tok-1", TWO, {
      organisation_id: "gaa",
      reason: "Wrong person",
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
