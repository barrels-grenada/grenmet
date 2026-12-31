import { expect, it, vi } from "vitest";
import { loadCourseFile } from "@/lib/hr-lessons";
import { sendHr } from "@/lib/hr-setup-write";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/hr-load", () => ({ loadHr: vi.fn() }));
vi.mock("@/lib/hr-setup-write", () => ({ sendHr: vi.fn() }));

it("says in plain words what is wrong, with the place counted from 1", async () => {
  const question = {
    correct_index: 0,
    id: "Q1",
    lesson: 1,
    options: ["No", "Yes"],
    question: "Made-up?",
    why: "It is.",
  };
  const wrong = async (lesson: object, asked: object[] = []) => {
    const outcome = await loadCourseFile("tok-1", {
      department_id: "met",
      lessons: [{ number: 1, title: "Made-up" }, lesson],
      organisation_id: "gaa",
      questions: asked,
    });
    return "wrong" in outcome ? outcome.wrong : [];
  };
  expect(await wrong({ number: 2 })).toEqual([
    "In lessons, entry 2: title is missing.",
  ]);
  expect(
    await wrong({
      link_url: "http://example.org",
      minutes: 900,
      number: "2",
      title: "",
    })
  ).toEqual([
    "In lessons, entry 2: number must be a whole number.",
    "In lessons, entry 2: title is empty.",
    "In lessons, entry 2: minutes must be 480 or less.",
    "In lessons, entry 2: link_url must be a whole address, starting with https://.",
  ]);
  expect(
    await wrong({ number: 2, title: "Fine" }, [
      { ...question, correct_index: 9 },
      { ...question, options: ["No", ""] },
      { ...question, options: ["No"] },
      { ...question, id: "Q 1" },
    ])
  ).toEqual([
    "In questions, entry 1: correct_index must be 5 or less.",
    "In questions, entry 2: options 2 is empty.",
    "In questions, entry 3: options needs at least 2 entries.",
    "In questions, entry 4: id may have only letters, digits, - and _, at most 40.",
  ]);
  expect(
    await loadCourseFile("tok-1", {
      department_id: "met",
      organisation_id: "gaa",
    })
  ).toEqual({ ok: false, wrong: ["lessons is missing."] });
  expect(sendHr).not.toHaveBeenCalled();
});

it("refuses a hostile address at once", async () => {
  const started = performance.now();
  const outcome = await loadCourseFile("tok-1", {
    department_id: "met",
    lessons: [
      {
        link_url: `https://${".".repeat(200_000)} x`,
        number: 1,
        title: "Made-up",
      },
    ],
    organisation_id: "gaa",
  });
  expect(outcome.ok).toBe(false);
  expect(performance.now() - started).toBeLessThan(1000);
});
