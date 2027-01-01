import { describe, expect, it } from "vitest";
import objectives from "@/island/objectives.json";
import questions from "@/island/questions.json";

const ids = new Set(objectives.map((objective) => objective.objective_id));

describe("Digital Grenada question data", () => {
  it("gives every question an id, one answer and its own wrong answers", () => {
    expect(new Set(questions.map((q) => q.id)).size).toBe(questions.length);
    for (const question of questions) {
      expect(question.q.trim(), question.id).not.toBe("");
      expect(question.a.trim(), question.id).not.toBe("");
      expect(question.w.length, question.id).toBeGreaterThan(0);
      expect(new Set([question.a, ...question.w]).size, question.id).toBe(
        question.w.length + 1
      );
    }
  });

  it("ties every question to a listed objective and covers them all", () => {
    for (const question of questions) {
      expect(ids.has(question.o), `${question.id} ${question.o}`).toBe(true);
    }
    expect(new Set(questions.map((q) => q.o))).toEqual(ids);
  });
});
