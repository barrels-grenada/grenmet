import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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
  CHECK_CONFLICT: "",
  FINDINGS_ON_PAGE: 50,
  loadFindings,
  ORDER_CONFLICT: "",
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

const LEFT_OUT = /^Findings about the work of one person are left out/u;
const ASK = /^Ask for a work order/u;
const SOLVED = /^It is solved/u;
const STILL_THERE = /^The fault is still there/u;
const OWN_REPAIR = /^You did the repair/u;
const LATER = /about a minute later/u;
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
  id: "fnd_1",
  inspection_id: "ins_1",
  location: "Apron 2",
  raised_at: new Date(Date.now() - 12 * 86_400_000).toISOString(),
  raised_by_name: "Ada",
  safety_case_reference: null,
  severity: "high",
  state_key: "as-seen",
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
      may: { order: false },
      reads: { orders: true, persons: true },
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
      expect(one.getAllByText(words)[0]).toBeVisible();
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

  it("offer a work order only where there is none, to somebody who may ask", async () => {
    const free = finding({ id: "fnd_2", status: "open", work_order_id: null });
    const data = [finding(), free];
    await open({ data, may: { order: true } }, { page: "2", place: "none" });
    const button = screen.getByRole("button", { name: ASK });
    const form = button.closest("form") as HTMLFormElement;
    expect(form).toHaveAttribute(
      "action",
      "/api/org/gaa/inspections/findings/fnd_2/order"
    );
    const sent = new FormData(form);
    expect([sent.get("page"), sent.get("place")]).toEqual(["2", "none"]);
    cleanup();
    await open({ data });
    expect(screen.queryByRole("button", { name: ASK })).toBeNull();
  });

  it("are solved only by somebody who may check, and not while the work goes on", async () => {
    const may = { check: true, order: false };
    const free = { status: "open", work_order_id: null };
    await open({ data: [finding(free)] });
    expect(screen.queryByText(SOLVED)).toBeNull();
    cleanup();
    await open({ data: [finding()], may });
    expect(screen.queryByText(SOLVED)).toBeNull();
    cleanup();
    await open(
      { data: [finding({ ...free, can_solve: true })], may },
      { page: "2", place: "none" }
    );
    expect(screen.queryByText(STILL_THERE)).toBeNull();
    const part = screen.getByText(SOLVED).closest("details") as HTMLElement;
    expect(part).not.toHaveAttribute("open");
    const form = part.querySelector("form") as HTMLFormElement;
    expect(form).toHaveAttribute(
      "action",
      "/api/org/gaa/inspections/findings/fnd_1/solve"
    );
    expect(Object.fromEntries(new FormData(form))).toMatchObject({
      note: "",
      page: "2",
      place: "none",
      state_key: "as-seen",
    });
  });

  it("shows the recovery actions the API allows while waiting for work orders", async () => {
    const may = { check: true, order: false };
    await open({
      data: [finding({ can_mark_not_solved: true, work_order_id: null })],
      may,
    });
    expect(screen.getByText(STILL_THERE)).toBeVisible();
    expect(screen.queryByText(SOLVED)).toBeNull();
    cleanup();
    await open({ data: [finding({ can_solve: true })], may });
    expect(screen.getByText(SOLVED)).toBeVisible();
    expect(screen.queryByText(STILL_THERE)).toBeNull();
  });

  it("can be called still there after the work, and not solved by who repaired", async () => {
    const done = {
      awaiting_check: true,
      can_mark_not_solved: true,
      work_order_status: "closed",
    };
    const may = { check: true, order: false };
    await open({ data: [finding({ ...done, can_solve: true })], may });
    expect(screen.getByText(SOLVED)).toBeVisible();
    expect(screen.getByText(STILL_THERE)).toBeVisible();
    cleanup();
    await open({
      data: [finding({ ...done, work_order_repaired_by: "u-me" })],
      may,
    });
    expect(screen.queryByText(SOLVED)).toBeNull();
    expect(screen.getByText(OWN_REPAIR)).toBeVisible();
    expect(screen.getByText(STILL_THERE)).toBeVisible();
  });

  it("are asked for one at a time, so that no refusal is lost", async () => {
    const fetchMock = vi.fn().mockReturnValue(new Promise(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    const one = { status: "open", work_order_id: null };
    await open({
      data: [finding({ ...one, id: "a" }), finding({ ...one, id: "b" })],
      may: { order: true },
    });
    const [first, second] = screen.getAllByRole("button", { name: ASK });
    fireEvent.click(first as HTMLElement);
    fireEvent.click(second as HTMLElement);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "still being saved"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("say that news of a work order comes later", async () => {
    await open({}, { place: "at:Apron 2" });
    expect(screen.getByText(LATER)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Read the list again" })
    ).toHaveAttribute(
      "href",
      "/gaa/inspections/findings?page=1&place=at%3AApron+2"
    );
  });

  it("keep a chosen place whose last finding was solved", async () => {
    await open({ count: 0, data: [] }, { place: "at:Gate 4" });
    expect(screen.getByLabelText("Place")).toHaveValue("at:Gate 4");
    expect(screen.getByText("Nothing is open here now.")).toBeVisible();
  });

  it("never say that nothing is open when the page is only too far on", async () => {
    await open({ count: 50, data: [] }, { page: "2" });
    expect(screen.queryByText("Nothing is open here now.")).toBeNull();
    expect(screen.getByRole("link", { name: "Page before" })).toBeVisible();
  });

  it("say what this person may not read", async () => {
    await open({
      by_place: [],
      by_severity: { critical: 0, high: 0, low: 0, medium: 0 },
      count: 0,
      data: [],
      reads: { orders: false, persons: false },
    });
    expect(
      screen.getByText("There are no open findings that you may read.")
    ).toBeVisible();
    expect(screen.getByText(LEFT_OUT)).toBeVisible();
    cleanup();
    await open({ reads: { orders: false, persons: true } });
    expect(screen.queryByText(LEFT_OUT)).toBeNull();
    expect(screen.queryByRole("link", { name: WORK_ORDER })).toBeNull();
    expect(screen.getByText("Work order WO-2026-0001")).toBeVisible();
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
    [{ work_order_id: null }, "A work order is asked for and on its way"],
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
      "Nobody: the fault is still there after the last work order",
    ],
  ])("say who has it: %j", (extra, words) => {
    expect(whoHasIt({ ...held, ...extra }, "u-me")).toBe(words);
  });

  it("count days, and are late only after the last day in Grenada", () => {
    const morning = Date.parse("2026-12-24T12:00:00Z");
    expect(openFor("2026-12-24T11:00:00Z", morning)).toBe("Open since today");
    // 23:00 in Grenada, the evening before.
    expect(openFor("2026-12-24T03:00:00Z", morning)).toBe("Open for 1 day");
    expect(openFor("2026-12-12T12:00:00Z", morning)).toBe("Open for 12 days");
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
