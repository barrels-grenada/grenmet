import { expect, it, vi } from "vitest";
import { loadCourseFile } from "@/lib/hr-lessons";
import { sendHr } from "@/lib/hr-setup-write";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/hr-load", () => ({ loadHr: vi.fn() }));
vi.mock("@/lib/hr-setup-write", () => ({ sendHr: vi.fn() }));

it("names the place in the file that is wrong, counted from 1", async () => {
  const outcome = await loadCourseFile("tok-1", {
    department_id: "met",
    lessons: [
      { number: 1, title: "Made-up" },
      { number: 0, title: "Made-up" },
    ],
    organisation_id: "gaa",
  });
  expect(outcome).toEqual({
    ok: false,
    wrong: [expect.stringContaining("lessons 2, number: ")],
  });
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
