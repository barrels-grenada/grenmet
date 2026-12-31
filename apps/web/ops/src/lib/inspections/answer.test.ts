import type { Criterion } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  answerBody,
  answerOf,
  answerProblem,
  answerSchema,
  answerShown,
  fails,
  stillNeeded,
} from "./answer";

const point = (extra: Partial<Criterion>): Criterion => ({
  key: "p1",
  kind: "pass_fail",
  label: "Edge lights",
  severity: "high",
  ...extra,
});
const friction = point({ kind: "number", max_value: 1, min_value: 0.4 });
const surface = point({
  choices: [{ value: "Dry" }, { fails: true, value: "Loose stones" }],
  kind: "choice",
});
const form = (extra: object) =>
  answerSchema.parse({ criterion: "p1", seen: "", ...extra });

describe("whether an answer is a fault", () => {
  it.each([
    [point({}), { answer: "fail" }, true],
    [point({}), { answer: "pass" }, false],
    [point({}), { answer: "not_checked" }, false],
    [friction, { answer: "value", value: "0.39" }, true],
    [friction, { answer: "value", value: "0.4" }, false],
    [friction, { answer: "value", value: "1" }, false],
    [friction, { answer: "value", value: "1.1" }, true],
    [friction, { answer: "value", value: "" }, false],
    [friction, { answer: "not_checked", value: "5" }, false],
    [surface, { answer: "choice:Loose stones" }, true],
    [surface, { answer: "choice:Dry" }, false],
    [point({ kind: "text" }), { answer: "value", value: "9" }, false],
  ])("follows the checklist (%#)", (criterion, answer, fault) => {
    expect(fails(criterion, answer)).toBe(fault);
  });
});

describe("what is sent", () => {
  const typed = { immediate_action: "Closed it", severity: "critical" };

  it("describes a fault only with an answer that is one", () => {
    expect(
      answerBody(point({}), form({ answer: "fail", ...typed }))
    ).toMatchObject({ result: "fail", ...typed });
    const fine = answerBody(point({}), form({ answer: "pass", ...typed }));
    expect(fine).toEqual({
      criterion_key: "p1",
      note: undefined,
      photo_ids: [],
      result: "pass",
    });
  });

  it("leaves out a number that was typed before 'Not checked'", () => {
    const body = answerBody(
      friction,
      form({ answer: "not_checked", note: "Rain", value: "0.5" })
    );
    expect(body).toEqual({
      criterion_key: "p1",
      note: "Rain",
      photo_ids: [],
      result: "not_checked",
    });
  });

  it("reads back as the answer that was pressed", () => {
    for (const [criterion, answer] of [
      [point({}), { answer: "fail" }],
      [friction, { answer: "value", value: "0.2" }],
      [surface, { answer: "choice:Dry" }],
    ] as const) {
      const shown = answerShown(criterion, form(answer));
      expect(answerOf(shown)).toBe(answer.answer);
      expect(shown.result).toBe(fails(criterion, answer) ? "fail" : "pass");
    }
  });
});

describe("what a browser without scripts sends", () => {
  it("may carry an empty level, which only a fault must not have", () => {
    const plain = { severity: "", severity_reason: "" };
    expect(form({ answer: "pass", ...plain }).severity).toBeUndefined();
    expect(
      answerSchema.safeParse({ answer: "pass", criterion: "p1", severity: "x" })
        .success
    ).toBe(false);
  });
});

describe("what stops an answer", () => {
  it.each([
    [point({}), { answer: "not_checked" }, "Write in the note why."],
    [friction, { answer: "value" }, "Fill in the answer."],
    [
      friction,
      { answer: "value", value: "wet" },
      "Write a number, with a point for decimals.",
    ],
    [
      point({}),
      { answer: "fail", severity: "low" },
      "Say why the level is lower than the checklist's.",
    ],
    [
      point({}),
      { answer: "fail", severity: "low", severity_reason: "Off the strip" },
      null,
    ],
    [point({}), { answer: "pass", severity: "low" }, null],
  ])("is said in words (%#)", (criterion, answer, problem) => {
    expect(answerProblem(criterion, form(answer))).toBe(problem);
  });
});

describe("what is needed before the end", () => {
  const given = (extra: object) => [
    {
      criterion_key: "p1",
      note: null,
      photo_ids: [],
      result: "fail" as const,
      ...extra,
    },
  ];
  const strict = point({ require_note: "always", require_photo: "on_fail" });

  it.each([
    [point({}), [], ["answer"]],
    [point({ required: false }), [], []],
    [point({}), given({}), []],
    [strict, given({}), ["photo", "note"]],
    [strict, given({ result: "pass" }), ["note"]],
    [strict, given({ result: "not_checked" }), []],
    [strict, given({ note: "Two out", photo_ids: ["f1"] }), []],
  ])("is what FastAPI would refuse (%#)", (criterion, answers, needs) => {
    expect(stillNeeded([criterion], answers).map((n) => n.needs)).toEqual(
      needs
    );
  });
});
