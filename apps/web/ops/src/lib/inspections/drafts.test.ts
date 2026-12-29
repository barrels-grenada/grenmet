import type { Criterion, Section } from "@barrelsgd/api-client";
import { criterionSchema, sectionSchema } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import type { Changed } from "@/lib/inspections/drafts";
import {
  move,
  NEW_PART,
  pointPrint,
  print,
  removePoint,
  renamePart,
  savePoint,
  unfinished,
} from "@/lib/inspections/drafts";
import {
  CHECKLIST_STEPS,
  newChecklistSchema,
  newPlanSchema,
} from "@/lib/inspections/setup-inputs";
import { DRAFT_NOTE, STARTER_BODY } from "@/lib/inspections/starters";

const KEY = "00000000-0000-4000-8000-0000000000aa";
const point = (key: string, extra: Partial<Criterion> = {}): Criterion => ({
  fault_label: "Fault",
  key,
  kind: "pass_fail",
  label: key,
  severity: "high",
  ...extra,
});
const LIST: Section[] = [
  { criteria: [point("a"), point("b")], key: "one", title: "One" },
  { criteria: [point("c")], key: "two", title: "Two" },
];
const shape = (changed: Changed) =>
  Array.isArray(changed)
    ? changed.map((s) => [s.key, ...s.criteria.map((c) => c.key)].join(" "))
    : changed;
const form = {
  kind: "pass_fail",
  label: "Lights",
  request: KEY,
  require_note: "on_fail",
  require_photo: "never",
  section: "one",
};
const sent = (extra: object = {}) =>
  CHECKLIST_STEPS.point.parse({ ...form, ...extra });
const said = (extra: object) =>
  CHECKLIST_STEPS.point.safeParse({ ...form, ...extra }).error?.issues[0]
    ?.message;

describe("a point of a draft", () => {
  it("is added once, however often it is sent", () => {
    const once = savePoint(LIST, sent());
    expect(shape(once)).toEqual([
      `one a b p_${KEY.replaceAll("-", "")}`,
      "two c",
    ]);
    expect(savePoint(once as Section[], sent())).toBe(once);
    expect(savePoint(once as Section[], sent({ label: "Other" }))).toBe(
      "twice"
    );
    // Another part is another wish too.
    expect(savePoint(once as Section[], sent({ section: "two" }))).toBe(
      "twice"
    );
    const part = sent({ new_section: "Three", section: NEW_PART });
    const parted = savePoint(LIST, part) as Section[];
    expect(savePoint(parted, part)).toBe(parted);
  });

  it("keeps the order of answers that mixes faults with others", () => {
    const choices = [
      { fails: true, value: "Bad" },
      { fails: false, value: "Good" },
      { fails: false, value: "Fair" },
    ];
    const mixed = point("c", { choices, kind: "choice" });
    const list = [{ ...LIST[1], criteria: [mixed] }] as Section[];
    const change = (choices_fine: string) => {
      const made = savePoint(
        list,
        sent({
          choices_fault: "Bad",
          choices_fine,
          key: "c",
          kind: "choice",
          section: "two",
          seen: pointPrint(mixed, "two"),
        })
      ) as Section[];
      return made[0]?.criteria[0]?.choices?.map((choice) => choice.value);
    };
    expect(change("Good\nFair")).toEqual(["Bad", "Good", "Fair"]);
    expect(change("Fair\nGood")).toEqual(["Fair", "Good", "Bad"]);
  });

  it("goes to another part, and the part it leaves empty goes away", () => {
    const seen = pointPrint(point("c"), "two");
    expect(shape(savePoint(LIST, sent({ key: "c", seen })))).toEqual([
      "one a b c",
    ]);
    const made = savePoint(
      LIST,
      sent({
        key: "a",
        new_section: "Three",
        section: NEW_PART,
        seen: pointPrint(point("a"), "one"),
      })
    );
    expect((made as Section[]).map((s) => s.title)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
  });

  it("is not saved over what somebody else changed", () => {
    const seen = pointPrint(point("a"), "one");
    const other = [
      { ...LIST[0], criteria: [point("a", { label: "New" }), point("b")] },
    ] as Section[];
    expect(savePoint(other, sent({ key: "a", seen }))).toBe("changed");
    expect(removePoint(other, { key: "a", seen: print(point("a")) })).toBe(
      "changed"
    );
    // Another point is no reason to refuse.
    expect(
      shape(
        savePoint(
          other,
          sent({ key: "b", seen: pointPrint(point("b"), "one") })
        )
      )
    ).toEqual(["one a b"]);
  });

  it("refuses a stale edit after the point moved to another part", () => {
    const original = point("a");
    const moved = [
      { ...LIST[0], criteria: [point("b")] },
      { ...LIST[1], criteria: [point("c"), original] },
    ] as Section[];

    expect(
      savePoint(
        moved,
        sent({
          key: "a",
          label: "New label",
          seen: pointPrint(original, "one"),
        })
      )
    ).toBe("changed");
    expect(shape(moved)).toEqual(["one b", "two c a"]);
  });

  it("is not removed when it is the last one", () => {
    const seen = print(point("c"));
    expect(shape(removePoint(LIST, { key: "c", seen }))).toEqual(["one a b"]);
    expect(removePoint([LIST[1] as Section], { key: "c", seen })).toBe("last");
  });

  it("moves one place, and only once when it is sent again", () => {
    const up = { key: "b", past: "a", to: "up", what: "point" } as const;
    const once = move(LIST, up);
    expect(shape(once)).toEqual(["one b a", "two c"]);
    expect(move(once as Section[], up)).toBe(once);

    const three = [
      {
        criteria: ["a", "b", "c"].map((key) => point(key)),
        key: "one",
        title: "One",
      },
    ];
    const down = { key: "a", past: "b", to: "down", what: "point" } as const;
    const lower = move(three, down);
    expect(shape(lower)).toEqual(["one b a c"]);
    expect(move(lower as Section[], down)).toBe(lower);

    const part = { key: "one", past: "two", to: "down", what: "part" } as const;
    const parts = move(LIST, part);
    expect(shape(parts)).toEqual(["two c", "one a b"]);
    expect(move(parts as Section[], part)).toBe(parts);
  });

  it("moves from an old page only past the neighbour shown there", () => {
    const keys = (...all: string[]) => [
      { criteria: all.map((key) => point(key)), key: "one", title: "One" },
    ];
    const up = { key: "c", past: "b", to: "up", what: "point" } as const;
    // Another one went away: it still has to go past "b".
    expect(shape(move(keys("b", "c"), up))).toEqual(["one c b"]);
    expect(move(keys("b", "new", "c"), up)).toBe("changed");
    expect(move(keys("a", "c"), up)).toBe("changed");
    expect(move(keys("a", "b"), up)).toBe("changed");
  });

  it("is saved already when the same change is sent again", () => {
    const change = sent({ key: "a", seen: pointPrint(point("a"), "one") });
    const once = savePoint(LIST, change) as Section[];
    expect(shape(once)).toEqual(["one a b", "two c"]);
    expect(savePoint(once, change)).toBe(once);
    expect(
      savePoint(
        once,
        sent({
          key: "a",
          label: "Other words",
          seen: pointPrint(point("a"), "one"),
        })
      )
    ).toBe("changed");

    const moved = sent({
      key: "a",
      new_section: "Three",
      section: NEW_PART,
      seen: pointPrint(point("a"), "one"),
    });
    const there = savePoint(LIST, moved) as Section[];
    expect(savePoint(there, moved)).toBe(there);
  });

  it("renames a part once when it is sent again", () => {
    const change = { key: "one", seen: print("One"), title: "1" };
    const once = renamePart(LIST, change) as Section[];
    expect(renamePart(once, change)).toBe(once);
  });

  it("knows a renamed part by its old name", () => {
    const seen = print("One");
    const made = renamePart(LIST, { key: "one", seen, title: "1" });
    expect(
      renamePart(made as Section[], { key: "one", seen, title: "2" })
    ).toBe("changed");
  });
});

describe("what the form of a point sends", () => {
  it("names the fault itself, and leaves the level to the person", () => {
    const { point: made } = sent();
    expect(made).toMatchObject({
      fault_label: "Fault: Lights",
      severity: null,
    });
    expect(
      unfinished([{ ...LIST[1], criteria: [{ ...made, key: "x" }] } as Section])
    ).toHaveLength(1);
    expect(criterionSchema.safeParse({ ...made, key: "x" }).success).toBe(true);
  });

  it("takes only what belongs to its kind", () => {
    const all = {
      choices_fault: "Bad",
      choices_fine: "Good\r\n\r\nFair ",
      max_value: "9",
      min_value: "0.4",
      severity: "low",
      unit: "mu",
    };
    expect(sent({ ...all, kind: "number" }).point).toMatchObject({
      choices: [],
      max_value: 9,
      min_value: 0.4,
      severity: "low",
      unit: "mu",
    });
    expect(sent({ ...all, kind: "choice" }).point).toMatchObject({
      choices: [
        { fails: false, value: "Good" },
        { fails: false, value: "Fair" },
        { fails: true, value: "Bad" },
      ],
      min_value: null,
      unit: null,
    });
    // Words are never a fault.
    expect(sent({ ...all, kind: "text" }).point).toMatchObject({
      fault_label: null,
      severity: null,
    });
  });

  it.each([
    [{ kind: "" }, "Choose how it is answered"],
    [{ label: " " }, "Say what is checked"],
    [{ section: NEW_PART }, "Give the new part a name"],
    [
      { kind: "number", max_value: "1", min_value: "2" },
      "The lowest number is above the highest",
    ],
    [
      { kind: "number", max_value: "x" },
      "Write a number, with a point for decimals.",
    ],
    [
      { choices_fine: "A", kind: "choice" },
      "Give at least two answers to choose from",
    ],
    [{ choices_fine: "A\nA", kind: "choice" }, "An answer is there twice"],
  ])("says what is wrong: %j", (extra, message) => {
    expect(said(extra)).toBe(message);
  });
});

describe("the ready drafts", () => {
  it.each(Object.entries(STARTER_BODY))(
    "%s fits FastAPI, says it is a draft and lacks nothing",
    (_, body) => {
      const sections = body.sections.map((s) => sectionSchema.parse(s));
      expect(unfinished(sections)).toEqual([]);
      const keys = sections.flatMap((s) => s.criteria.map((c) => c.key));
      expect(new Set(keys).size).toBe(keys.length);
      expect(body.description).toContain(DRAFT_NOTE);
    }
  );

  it("asks an own checklist for its first point", () => {
    const own = { request: KEY, starter: "own" };
    expect(newChecklistSchema.safeParse(own).success).toBe(false);
    expect(
      newChecklistSchema.safeParse({ request: KEY, starter: "" }).error
        ?.issues[0]?.message
    ).toBe("Choose a draft");
  });
});

describe("what the form of a plan sends", () => {
  const plan = {
    close_minutes: "240",
    day_1: "on",
    frequency: "daily",
    grace_minutes: "60",
    month_day: "",
    request: KEY,
    template_id: "itp_0123456789abcdef",
    time_0: "18:00",
    time_1: "06:00",
    time_2: "",
    time_3: "06:00",
  };
  const problem = (extra: object) =>
    newPlanSchema.safeParse({ ...plan, ...extra }).error?.issues[0]?.message;

  it("puts the times in order and drops what does not belong", () => {
    expect(newPlanSchema.parse(plan).plan).toEqual({
      assignee_user_id: undefined,
      close_minutes: 240,
      frequency: "daily",
      grace_minutes: 60,
      location: null,
      month_day: null,
      name: undefined,
      times: ["06:00", "18:00"],
      weekdays: [],
    });
    expect(
      newPlanSchema.parse({ ...plan, frequency: "weekly" }).plan.weekdays
    ).toEqual([1]);
  });

  it.each([
    [{ time_0: "", time_1: "", time_3: "" }, "Give at least one time"],
    [{ time_0: "25:00" }, "Choose a time"],
    [{ day_1: undefined, frequency: "weekly" }, "Choose the days of the week"],
    [{ frequency: "monthly" }, "Choose the day of the month"],
    [{ close_minutes: "30" }, "A round is late first and missed after that"],
    [{ template_id: "" }, "Choose a checklist"],
  ])("says what is wrong: %j", (extra, message) => {
    expect(problem(extra)).toBe(message);
  });
});
