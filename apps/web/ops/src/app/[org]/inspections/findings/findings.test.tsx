import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loadFindings = vi.hoisted(() => vi.fn());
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
vi.mock("@/lib/inspections/findings", () => ({
  FINDINGS_ON_PAGE: 50,
  loadFindings,
}));

import { ReportFrame } from "@/components/report-frame";
import {
  isOverdue,
  openFor,
  placeAsked,
  placeValue,
  whoHasIt,
} from "@/lib/inspections/finding-words";
import FindingsPage from "./page";

const WORK_ORDER = /^Work order/u;
const held = {
  awaiting_check: false,
  status: "work_ordered" as const,
  work_order_assigned_to: null,
  work_order_assigned_to_name: null,
  work_order_id: "wor_1",
  work_order_reason: null,
  work_order_status: "assigned",
  work_order_taken: false,
  work_order_team: null,
};
const finding = (extra: object = {}) => ({
  ...held,
  age_days: 12,
  id: "fnd_1",
  inspection_id: "ins_1",
  location: "Apron 2",
  raised_at: "2026-12-12T12:00:00Z",
  raised_by_name: "Ada",
  safety_case_reference: null,
  severity: "high",
  solve_before: "2020-01-01",
  title: "Edge light out",
  work_order_number: "WO-2026-0001",
  ...extra,
});

async function open(data: object, asked: Record<string, string> = {}) {
  loadFindings.mockResolvedValue({
    data: {
      by_place: [
        { count: 2, location: "Apron 2" },
        { count: 1, location: null },
      ],
      by_severity: { critical: 0, high: 2, low: 1, medium: 0 },
      count: 3,
      data: [finding()],
      ...data,
    },
    kind: "ok",
    organisationName: "Example Airport",
  });
  const page = await FindingsPage({
    params: Promise.resolve({ org: "gaa" }),
    searchParams: Promise.resolve(asked),
  });
  expect(page.type).toBe(ReportFrame);
  render(await ReportFrame(page.props));
}

afterEach(cleanup);

describe("the open findings", () => {
  it("say what, where, how serious, who has it and for how long", async () => {
    await open({
      data: [
        finding({
          work_order_assigned_to: "u2",
          work_order_assigned_to_name: "Bo",
        }),
      ],
    });
    expect(
      screen.getByText("3 open findings", { exact: false })
    ).toHaveTextContent("3 open findings in all places: 2 High, 1 Low.");
    const [row] = screen.getAllByRole("listitem");
    const one = within(row as HTMLElement);
    for (const words of [
      "High",
      "Edge light out",
      "Apron 2",
      "Open for 12 days",
      "Who has it: Bo",
    ]) {
      expect(one.getByText(words)).toBeVisible();
    }
    expect(one.getByText("Late", { exact: false })).toBeVisible();
    expect(one.getByRole("link", { name: WORK_ORDER })).toHaveAttribute(
      "href",
      "/gaa/work/wor_1"
    );
  });

  it("are asked for by the place in the address, which stays chosen", async () => {
    await open({}, { page: "2", place: "at:Apron 2" });
    expect(loadFindings).toHaveBeenCalledWith("tok", "gaa", {
      page: 2,
      place: { kind: "at", name: "Apron 2" },
    });
    const field = screen.getByLabelText("Place");
    expect(field).toHaveValue("at:Apron 2");
    expect(field.closest("form")).toHaveAttribute(
      "action",
      "/gaa/inspections/findings"
    );
    expect(
      within(field).getByRole("option", { name: "No place given (1)" })
    ).toHaveValue("none");
  });

  it("keep a chosen place whose last finding was solved", async () => {
    await open({ count: 0, data: [] }, { place: "at:Gate 4" });
    expect(screen.getByLabelText("Place")).toHaveValue("at:Gate 4");
    expect(screen.getByText("Nothing is open here now.")).toBeVisible();
  });

  it("keep the place on the next page", async () => {
    await open({ count: 120 }, { place: "none" });
    expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute(
      "href",
      "/gaa/inspections/findings?page=2&place=none"
    );
  });
});

describe("the words of a finding", () => {
  it.each([
    [
      { status: "open" as const, work_order_id: null },
      "Nobody: no work order yet",
    ],
    [{ work_order_id: null }, "A work order is asked for"],
    [{}, "Nobody has taken the work order yet"],
    [
      { work_order_taken: true },
      "Somebody has the work order. Your role does not show who",
    ],
    [{ work_order_team: "Electrical" }, "Team Electrical"],
    [{ work_order_assigned_to: "u-me" }, "You"],
    [{ awaiting_check: true }, "The work is done and waits for a check"],
    [
      {
        status: "open" as const,
        work_order_reason: "Not ours",
        work_order_status: "refused",
      },
      "Nobody: no work order was made. Not ours",
    ],
    [
      { status: "open" as const, work_order_status: "not_solved" },
      "Nobody: the work was done, but the fault is still there",
    ],
  ])("say who has it: %j", (extra, words) => {
    expect(whoHasIt({ ...held, ...extra }, "u-me")).toBe(words);
  });

  it("count days, and are late only after the last day in Grenada", () => {
    expect(openFor(0)).toBe("Open since today");
    expect(openFor(1)).toBe("Open for 1 day");
    // 03:00 UTC on the 25th is still the 24th in Grenada.
    const night = Date.parse("2026-12-25T03:00:00Z");
    expect(isOverdue("2026-12-24", night)).toBe(false);
    expect(isOverdue("2026-12-23", night)).toBe(true);
  });

  it("read the place from the address and write it back", () => {
    for (const value of ["", "none", "at:none", "at:Gate 4 & 5"]) {
      expect(placeValue(placeAsked(value))).toBe(value);
    }
    expect(placeAsked("elsewhere")).toEqual({ kind: "all" });
    expect(placeAsked(["at:a", "at:b"])).toEqual({ kind: "all" });
  });
});
