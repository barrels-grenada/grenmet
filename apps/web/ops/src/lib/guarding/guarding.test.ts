import { expect, it, vi } from "vitest";

vi.mock("@/lib/api", () => ({}));
vi.mock("@/lib/org-calls", () => ({}));

import { airportFrom, pageFrom } from "./data";
import {
  acceptSchema,
  handoverSchema,
  leaveSchema,
  newPatrolSchema,
  newPostSchema,
  reportSchema,
} from "./inputs";
import { SECURITY_PAGE, securityFormPage } from "./pages";
import { roundWords } from "./words";

it("knows the page of each form", () => {
  const page = (route: string) => securityFormPage("gaa", `security/${route}`);
  expect(page("register/shift")).toBe("/gaa/security");
  expect(page("register/report")).toBe("/gaa/security/reports/new");
  expect(page("posts/p-1/take")).toBe("/gaa/security");
  expect(page("patrols/p-1/edit")).toBe("/gaa/security/setup");
  expect(page("rounds/r-1/point")).toBe("/gaa/security/rounds/r-1");
  expect(page("reports/r-1/delete")).toBeNull();
  expect(page("register/constructor")).toBeNull();
  expect(securityFormPage("gaa", "passes")).toBeNull();
});

it("shows a notice once on every page with a form", () => {
  for (const path of ["", "/setup", "/reports/new", "/rounds/r-1"]) {
    expect(SECURITY_PAGE.test(`/gaa/security${path}`)).toBe(true);
  }
  expect(SECURITY_PAGE.test("/gaa/security/people")).toBe(false);
});

it("says how many rounds were walked", () => {
  expect(roundWords({ complete: 1, stopped: 0, walking: 0 })).toBe(
    "1 round complete"
  );
  expect(
    roundWords({ complete: 1, per_shift: 3, stopped: 1, walking: 1 })
  ).toBe("1 of 3 rounds complete, 1 stopped early, 1 under way");
});

it("leaves out what is no airport and no page", () => {
  expect(airportFrom("TGPY")).toBe("TGPY");
  expect(airportFrom("tgpy&x=1")).toBeUndefined();
  expect([pageFrom("3"), pageFrom("0"), pageFrom("x")]).toEqual([3, 1, 1]);
});

it.each([
  ["post", newPostSchema.shape.name, 80],
  ["where", reportSchema.shape.place, 120],
  ["reason", acceptSchema.shape.alone_reason, 500],
  ["note", leaveSchema.shape.note, 1000],
  ["note", handoverSchema.shape.note, 2000],
  ["what happened", reportSchema.shape.text, 5000],
  ["what you did", reportSchema.shape.action_taken, 5000],
] as const)("requires readable %s up to its limit", (name, schema, max) => {
  for (const value of ["...", "\u115f\u3164", "A\0", "a".repeat(max + 1)]) {
    const result = schema.safeParse(value);
    expect(result.error?.issues[0]?.message.toLowerCase()).toContain(name);
  }
  for (const value of ["文", "١", "𐐀".repeat(max)])
    expect(schema.parse(value)).toBe(value);
  for (const value of ["", "   "]) {
    if (schema.isOptional()) expect(schema.parse(value)).toBeNull();
    else expect(schema.safeParse(value).success).toBe(false);
  }
});
it("checks each patrol point", () => {
  const result = newPatrolSchema.shape.points.safeParse("One\n???");
  expect(result.error?.issues[0]?.message.toLowerCase()).toContain("point");
});
