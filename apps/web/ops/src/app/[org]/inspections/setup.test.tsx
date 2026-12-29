import { sectionSchema } from "@barrelsgd/api-client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadChecklist: vi.fn(),
  loadChecklists: vi.fn(),
  loadPlans: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({
      accessToken: "tok",
      email: "a@example.com",
      name: "Example Person",
      userId: "u-me",
    }),
}));
vi.mock("@/lib/inspections/setup", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/inspections/setup")
  >("@/lib/inspections/setup");
  return { ...actual, ...loads };
});

import { PointPage } from "@/components/inspections/point-page";
import { ReportFrame } from "@/components/report-frame";
import { removePoint } from "@/lib/inspections/drafts";
import { CHECKLIST_STEPS } from "@/lib/inspections/setup-inputs";
import { DRAFT_NOTE } from "@/lib/inspections/starters";
import ChecklistPage from "./checklists/[id]/page";
import ChecklistsPage from "./checklists/page";
import PlansPage from "./plans/page";

const ID = "itp_0123456789abcdef";
const NOT_COMPARED = /not compared with ICAO Doc 9137/u;
const APPROVED = /approves this checklist/u;
const CHANGE = /^Runway round$/u;
const HOW_SERIOUS = /^How serious/u;
const LOWEST = /^Lowest/u;
const MOVE = /^Move/u;
const PLANNED = /^Every Monday and Friday at 06:00 and 18:00$/u;
const PUBLISH = /^Publish version/u;
const PEOPLE = [{ name: "Ada", role: "inspector", user_id: "u2" }];
const YOURS = /^Answers that are in order/u;

const params = Promise.resolve({ id: ID, org: "gaa" });
const ALL = { id: "u-me", plan: true, publish: true, write: true };
const READER = { id: "u-me", plan: false, publish: false, write: false };
const point = (key: string, severity: string | null = "high") => ({
  fault_label: "Fault",
  key,
  kind: "pass_fail",
  label: `Point ${key}`,
  severity,
});
const draft = (...criteria: object[]) => ({
  description: `${DRAFT_NOTE} More.`,
  draft: {
    revision: 2,
    sections: [{ criteria, key: "one", title: "One" }],
    version: 1,
  },
  has_draft: true,
  id: ID,
  name: "Runway round",
  published: null,
  published_version: null,
});

async function show(element: React.ReactElement) {
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  data,
  kind: "ok",
  organisationName: "Example Airport",
});

afterEach(cleanup);

describe("the checklists", () => {
  it("offers drafts to start from, with nothing chosen", async () => {
    loads.loadChecklists.mockResolvedValue(ok({ checklists: [], may: ALL }));
    await show(await ChecklistsPage({ params }));
    expect(screen.getByLabelText("Draft to start from")).toHaveValue("");
    expect(screen.getByRole("option", { name: "Apron round" })).toBeVisible();
  });
});

describe("one checklist", () => {
  const open = async (checklist: object, may: object = ALL) => {
    loads.loadChecklist.mockResolvedValue(ok({ checklist, may }));
    await show(await ChecklistPage({ params }));
  };

  it("is published by a person who ticks that it is approved", async () => {
    await open(draft(point("a"), point("b")));
    const header = within(screen.getByRole("main")).getByText(DRAFT_NOTE, {
      exact: false,
      selector: "p",
    });
    expect(header).toBeVisible();
    expect(screen.getByText(NOT_COMPARED)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: APPROVED })).not.toBeChecked();
    const button = screen.getByRole("button", { name: PUBLISH });
    const sent = new FormData(button.closest("form") ?? undefined);
    expect(Object.fromEntries(sent)).toMatchObject({
      revision: "2",
      version: "1",
    });
    // The first goes down, the last goes up.
    expect(screen.getAllByRole("button", { name: MOVE })).toHaveLength(2);
  });

  it("names the points that lack a level instead of publishing", async () => {
    await open(draft(point("a"), point("b", null)));
    expect(screen.queryByRole("button", { name: PUBLISH })).toBeNull();
    expect(screen.getByRole("link", { name: "Point b" })).toHaveAttribute(
      "href",
      `/gaa/inspections/checklists/${ID}/points/b`
    );
  });

  it("can only be read by the others, and is no draft once in use", async () => {
    const { draft: published, ...rest } = draft(point("a"));
    await open(
      { ...rest, draft: null, published, published_version: 1 },
      READER
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(DRAFT_NOTE, { exact: false })).toBeNull();
    expect(screen.getByText("More.")).toBeVisible();
  });
});

describe("a point", () => {
  it("asks what belongs to how it is answered", async () => {
    loads.loadChecklist.mockResolvedValue(
      ok({ checklist: draft(point("a")), may: ALL })
    );
    await show(PointPage({ id: ID, org: "gaa" }));
    const kind = screen.getByLabelText("How it is answered");
    expect(kind).toHaveValue("");
    expect(screen.getByLabelText(HOW_SERIOUS)).toHaveValue("");
    fireEvent.change(kind, { target: { value: "number" } });
    expect(screen.getByLabelText(LOWEST)).toBeVisible();
    fireEvent.change(kind, { target: { value: "choice" } });
    expect(screen.queryByLabelText(LOWEST)).toBeNull();
    expect(screen.getByLabelText(YOURS)).toBeVisible();
    fireEvent.change(kind, { target: { value: "text" } });
    expect(screen.queryByLabelText(HOW_SERIOUS)).toBeNull();
  });

  it("shows what is saved", async () => {
    loads.loadChecklist.mockResolvedValue(
      ok({ checklist: draft(point("a")), may: ALL })
    );
    await show(PointPage({ id: ID, org: "gaa", point: "a" }));
    expect(screen.getByLabelText(HOW_SERIOUS)).toHaveValue("high");
    expect(screen.getByLabelText("Part of the checklist")).toHaveValue("one");
  });

  it("refuses removal from a page opened before the point moved", async () => {
    const original = draft(point("a"), point("b"));
    const sections = sectionSchema.array().parse(original.draft.sections);
    loads.loadChecklist.mockResolvedValue(
      ok({
        checklist: { ...original, draft: { ...original.draft, sections } },
        may: ALL,
      })
    );
    await show(PointPage({ id: ID, org: "gaa", point: "a" }));
    const form = screen.getByText("Remove it").closest("form");
    if (!form) throw new Error("Missing removal form");
    const removal = CHECKLIST_STEPS.remove.parse(
      Object.fromEntries(new FormData(form))
    );
    const moved = [
      { criteria: [point("b")], key: "one", title: "One" },
      { criteria: [point("a")], key: "two", title: "Two" },
    ];
    expect(removePoint(sectionSchema.array().parse(moved), removal)).toBe(
      "changed"
    );
  });
});

describe("the plans", () => {
  const plan = {
    active: false,
    assignee_user_id: null,
    close_minutes: 240,
    frequency: "weekly",
    grace_minutes: 60,
    id: "ipl_0123456789abcdef",
    location: "Runway",
    month_day: null,
    name: "Runway round",
    template_id: ID,
    times: ["06:00", "18:00"],
    weekdays: [0, 4],
  };
  const checklist = { id: ID, name: "Runway", published_version: 1 };

  it("says when a round is due, and that it is paused", async () => {
    loads.loadPlans.mockResolvedValue(
      ok({
        checklists: [checklist],
        may: ALL,
        people: PEOPLE,
        places: [],
        plans: [{ ...plan, assignee_user_id: "u2" }],
      })
    );
    await show(await PlansPage({ params }));
    expect(screen.getByText(PLANNED)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Go on again Runway round" })
    ).toBeVisible();
    const change = screen.getByText(CHANGE, { selector: "summary *" });
    const form = within(change.closest("details") as HTMLElement);
    expect(screen.getByText("For Ada.")).toBeVisible();
    expect(form.getByLabelText("Who does it")).toHaveValue("u2");
    expect(form.getByLabelText("Time 2")).toHaveValue("18:00");
    expect(form.getByLabelText("Friday")).toBeChecked();
    expect(form.getByLabelText("Tuesday")).not.toBeChecked();
  });

  it("needs a published checklist first", async () => {
    loads.loadPlans.mockResolvedValue(
      ok({
        checklists: [{ ...checklist, published_version: null }],
        may: ALL,
        people: null,
        places: [],
        plans: [],
      })
    );
    await show(await PlansPage({ params }));
    expect(
      screen.getByRole("link", { name: "Go to the checklists" })
    ).toBeVisible();
  });
});
