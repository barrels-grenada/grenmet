import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loads = vi.hoisted(() => ({
  loadInspection: vi.fn(),
  loadToday: vi.fn(),
}));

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
      name: "Example Person",
      email: "a@example.com",
      userId: "u-me",
    }),
}));
vi.mock("@/lib/inspections/data", () => ({
  ...loads,
  ANSWER_CONFLICT: "",
  FINISH_CONFLICT: "",
  START_CONFLICT: "",
}));

import { ReportFrame } from "@/components/report-frame";
import FinishPage from "./[id]/finish/page";
import InspectionPage from "./[id]/page";
import InspectionsPage from "./page";

const TEMPLATE = "itp_0123456789abcdef";
const DUE = "2026-12-24T10:00:00Z";
const START = /^Start: Runway round/u;
const ANYWAY = /^Start anyway/u;
const GO_ON = /^Go on/u;
const LATE = /^Late/u;
const NO_ACCESS = /or Inspections is not/u;

async function show(page: Promise<React.ReactElement>) {
  const element = await page;
  render(await ReportFrame(element.props as Parameters<typeof ReportFrame>[0]));
}
const ok = (data: unknown) => ({
  kind: "ok",
  organisationName: "Example Airport",
  data,
});
const params = Promise.resolve({ id: "ins_0123456789abcdef", org: "gaa" });

const round = (extra: object) => ({
  assignee_user_id: null,
  due_at: DUE,
  ends_at: DUE,
  inspection_id: null,
  location: "Runway 10/28",
  missed: false,
  name: "Runway round",
  overdue: false,
  plan_id: "ipl_0123456789abcdef",
  starts_at: DUE,
  state: "due",
  template_id: TEMPLATE,
  ...extra,
});
const template = { id: TEMPLATE, name: "Runway", published_version: 3 };
const today = (occurrences: object[], ad_hoc: object[] = []) => ({
  may: { finish: true, write: true },
  places: ["Apron"],
  templates: [template],
  today: { ad_hoc, day: "2026-12-24", occurrences },
});

afterEach(cleanup);

describe("the inspections of today", () => {
  it("starts a planned round with everything the system knows", async () => {
    loads.loadToday.mockResolvedValue(
      ok(today([round({ assignee_user_id: "u-me" })]))
    );
    await show(InspectionsPage({ params }));
    expect(screen.getByText("Yours")).toBeVisible();
    const button = screen.getByRole("button", { name: START });
    const sent = new FormData(button.closest("form") ?? undefined);
    expect(Object.fromEntries(sent)).toMatchObject({
      due_at: DUE,
      plan_id: "ipl_0123456789abcdef",
      template: `${TEMPLATE}.3`,
    });
  });

  it("puts what needs somebody first, and goes on with a started one", async () => {
    loads.loadToday.mockResolvedValue(
      ok(
        today([
          round({ due_at: "2026-12-24T08:00:00Z", state: "missed" }),
          round({ state: "late" }),
          round({ inspection_id: "ins_1", state: "under_way" }),
        ])
      )
    );
    await show(InspectionsPage({ params }));
    const parts = screen.getAllByRole("region");
    expect(parts.map((part) => part.getAttribute("aria-label"))).toEqual([
      "To do now",
      "Missed",
    ]);
    const [now, missed] = parts;
    const rows = within(now as HTMLElement).getAllByRole("listitem");
    expect(
      within(rows[0] as HTMLElement).getByRole("link", { name: GO_ON })
    ).toHaveAttribute("href", "/gaa/inspections/ins_1");
    expect(within(rows[1] as HTMLElement).getByText(LATE)).toBeVisible();
    expect(
      within(missed as HTMLElement).getByRole("button", { name: ANYWAY })
    ).toBeVisible();
  });

  it("starts nothing without a published checklist, and says so", async () => {
    loads.loadToday.mockResolvedValue(
      ok({ ...today([round({})]), templates: [] })
    );
    await show(InspectionsPage({ params }));
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      screen.getByText("Its checklist is not published yet.")
    ).toBeVisible();
  });

  it("offers no start to somebody who only reads", async () => {
    loads.loadToday.mockResolvedValue(
      ok({ ...today([round({})]), may: { finish: false, write: false } })
    );
    await show(InspectionsPage({ params }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("names the product that is missing", async () => {
    loads.loadToday.mockResolvedValue({ kind: "no-access" });
    await show(InspectionsPage({ params }));
    expect(screen.getByText(NO_ACCESS)).toBeVisible();
  });
});

const criterion = { key: "lights", kind: "pass_fail", label: "Edge lights" };
const ALL = { finish: true, write: true };
const inspection = {
  answers: [],
  due_at: DUE,
  failed_count: null,
  findings: [],
  finished_at: null,
  location: "Runway 10/28",
  not_answered: null,
  not_applicable: null,
  not_checked: null,
  open_findings: [],
  result: null,
  sections: [{ criteria: [criterion], key: "lighting", title: "Lighting" }],
  signature_name: null,
  started_at: DUE,
  status: "in_progress",
  template_name: "Runway",
};

describe("one inspection", () => {
  it("opens to be filled in while it is under way", async () => {
    loads.loadInspection.mockResolvedValue(ok({ inspection, may: ALL }));
    await show(InspectionPage({ params }));
    expect(screen.getByRole("button", { name: "In order" })).toBeVisible();
  });

  it("never calls a finished one in order when points were left out", async () => {
    loads.loadInspection.mockResolvedValue(
      ok({
        inspection: {
          ...inspection,
          finished_at: DUE,
          not_checked: 1,
          result: "none",
          signature_name: "Example Person",
          status: "finished",
        },
        may: ALL,
      })
    );
    await show(InspectionPage({ params }));
    const result = screen.getByRole("region", { name: "Result" });
    expect(within(result).getByText("No overall result")).toBeVisible();
    expect(within(result).getByText("Points 1 not checked.")).toBeVisible();
  });
});

describe("looking it over", () => {
  const answer = {
    client_key: "k1",
    criterion_key: "lights",
    known_finding_id: null,
    location: "Light 14",
    note: "Dark",
    photo_ids: [],
    result: "fail",
    severity: "high",
  };
  const finish = (answers: object[], may = ALL) => {
    loads.loadInspection.mockResolvedValue(
      ok({ inspection: { ...inspection, answers }, may })
    );
    return show(FinishPage({ params }));
  };

  it("shows what is needed and no signature until it is there", async () => {
    await finish([]);
    expect(screen.getByText("Needs an answer")).toBeVisible();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("shows the faults, and leaves the signature empty", async () => {
    await finish([answer]);
    const faults = screen.getByRole("region", { name: "Faults" });
    expect(within(faults).getByText("High, Light 14")).toBeVisible();
    expect(screen.getByRole("textbox")).toHaveValue("");
    const form = screen.getByRole("button").closest("form");
    expect(new FormData(form ?? undefined).get("answer_keys")).toBe('["k1"]');
  });

  it("does not let somebody sign who may not", async () => {
    await finish([answer], { finish: false, write: true });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
