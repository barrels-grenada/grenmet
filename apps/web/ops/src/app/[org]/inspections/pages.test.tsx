import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const GO_ON_FIRST = /has to go on with it first/u;
const loads = vi.hoisted(() => ({
  loadInspection: vi.fn(),
  loadToday: vi.fn(),
}));

const cookie = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: cookie }),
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
  CORRECTION_CONFLICT: "",
  FAULT_WAITS: "A fault waits",
  FINISH_CONFLICT: "Something changed",
  PAUSE_CONFLICT: "",
  START_CONFLICT: "",
}));

import { ReportFrame } from "@/components/report-frame";
import FinishPage from "./[id]/finish/page";
import InspectionPage from "./[id]/page";
import InspectionsPage from "./page";

const TEMPLATE = "itp_0123456789abcdef";
const DUE = "2026-12-24T10:00:00Z";
const START = /^Start Runway round/u;
const ANYWAY = /^Start anyway/u;
const GO_ON = /^Go on/u;
const LATE = /^Late/u;
const CLOSED_BY = /^Closed .* by Example Supervisor/u;
const UNKNOWN = /so nobody knows who did it/u;
const SAME = /^The same person did the repair/u;
const NO_PLACE = /Your role does not show its place/u;
const NOT_SHOWN = /you sign without seeing them/u;
const BY_CY = /^Reported too, .* by Cy: Fault$/u;
const REPORTED = /^A fault was reported here, .* by Cy:$/u;
const DECIDED = /^Decided otherwise, .* by Bo: In order$/u;
const DECIDED_BY_NONE = /^Decided otherwise, [^b]*: In order$/u;
const AGAIN = /^Answered again, .* by Bo: Fault$/u;
const NOBODY = /Nobody decided about this fault/u;
const ALSO = /^A fault was also reported at 1 point,/u;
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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
          round({
            inspection_id: "ins_1",
            plan_id: "ipl_0000000000000001",
            state: "under_way",
          }),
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

  it("offers an early start only from the time FastAPI gives", async () => {
    vi.useFakeTimers();
    loads.loadToday.mockResolvedValue(
      ok(
        today([
          round({
            due_at: "2026-12-25T01:00:00Z",
            earliest_start_at: "2026-12-24T13:00:00Z",
            state: "upcoming",
          }),
        ])
      )
    );
    vi.setSystemTime(new Date("2026-12-24T10:00:00Z"));
    await show(InspectionsPage({ params }));
    expect(screen.queryByRole("button", { name: ANYWAY })).toBeNull();
    cleanup();
    vi.setSystemTime(new Date("2026-12-24T13:00:00Z"));
    await show(InspectionsPage({ params }));
    expect(screen.getByRole("button", { name: ANYWAY })).toBeVisible();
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
    cleanup();
    loads.loadInspection.mockResolvedValue({ kind: "no-access" });
    await show(InspectionPage({ params }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Your role does not include the inspection"
    );
  });
});

const criterion = { key: "lights", kind: "pass_fail", label: "Edge lights" };
const ALL = { correct: true, finish: true, write: true };
const inspection = {
  answers: [],
  corrections: [] as object[],
  due_at: DUE,
  failed_count: null,
  findings: [],
  finished_at: null,
  location: "Runway 10/28",
  not_answered: null,
  not_applicable: null,
  not_checked: null,
  open_findings: [],
  replaced_answers: [] as object[],
  result: null,
  sections: [{ criteria: [criterion], key: "lighting", title: "Lighting" }],
  signature_name: null,
  started_at: DUE,
  status: "in_progress",
  template_name: "Runway",
};

describe("one inspection", () => {
  it("shows a zero reading and its unit in the finished record", async () => {
    loads.loadInspection.mockResolvedValue(
      ok({
        inspection: {
          ...inspection,
          answers: [
            {
              criterion_key: "lights",
              number: 0,
              photo_ids: [],
              result: "pass",
            },
          ],
          finished_at: DUE,
          sections: [
            {
              criteria: [{ ...criterion, kind: "number", unit: "mm" }],
              key: "lighting",
              title: "Lighting",
            },
          ],
          status: "finished",
        },
        may: ALL,
      })
    );
    await show(InspectionPage({ params }));
    expect(screen.getByText("0 mm")).toBeVisible();
  });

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

describe("finishing an inspection of a person's work", () => {
  const answered = {
    client_key: "k1",
    criterion_key: "lights",
    result: "fail",
  };
  const open = async (persons: boolean, answers: object[] = [answered]) => {
    const subject = { kind: "person_work", name: null, reference: null };
    const noted = { ...criterion, require_note: "on_fail" };
    loads.loadInspection.mockResolvedValue(
      ok({
        inspection: {
          ...inspection,
          answers,
          sections: [{ criteria: [noted], key: "lighting", title: "Lighting" }],
          started_by: "u-other",
          subject,
        },
        may: { ...ALL, persons },
      })
    );
    await show(FinishPage({ params }));
  };
  const sign = () => screen.queryByRole("button", { name: "Sign and finish" });

  it("leaves withheld notes to FastAPI, and says that they are not shown", async () => {
    await open(false);
    expect(screen.getByText(NOT_SHOWN)).toBeVisible();
    expect(sign()).toBeVisible();
    cleanup();
    await open(false, []);
    expect(sign()).toBeNull();
    cleanup();
    await open(true);
    expect(screen.queryByText(NOT_SHOWN)).toBeNull();
    expect(sign()).toBeNull();
  });

  it("asks for the note of one's own answer, and gives no level to another's", async () => {
    await open(false, [{ ...answered, answered_by: "u-me" }]);
    expect(screen.getByText("Needs a note")).toBeVisible();
    expect(sign()).toBeNull();
    expect(screen.getByText("Medium")).toBeVisible();
    cleanup();
    await open(false, [{ ...answered, answered_by: null }]);
    expect(screen.queryByText("Medium")).toBeNull();
  });
});

describe("a fault behind another answer", () => {
  const said = (key: string, result: string, extra: object) => ({
    choice: null,
    client_key: key,
    client_time: DUE,
    criterion_key: "lights",
    note: null,
    number: null,
    photo_ids: [],
    received_at: DUE,
    result,
    text: null,
    ...extra,
  });
  const both = {
    ...inspection,
    answers: [said("k-ann", "pass", {})],
    replaced_answers: [
      said("k-old", "pass", { note: "Answered before" }),
      said("k-cy", "fail", {
        answered_by_name: "Cy",
        needs_decision: true,
        note: "Two lights out",
      }),
    ],
  };
  const sign = () => screen.queryByRole("button", { name: "Sign and finish" });

  it("keeps the inspection from being signed, and shows both", async () => {
    loads.loadInspection.mockResolvedValue(
      ok({ inspection: both, may: { ...ALL, persons: true } })
    );
    await show(FinishPage({ params }));
    const needed = within(
      screen.getByRole("region", { name: "Still needed before you can finish" })
    );
    expect(needed.getByText("It counts as: In order")).toBeVisible();
    expect(needed.getByText(BY_CY)).toBeVisible();
    expect(needed.getByText("Two lights out")).toBeVisible();
    expect(screen.queryByText("Answered before")).toBeNull();
    expect(sign()).toBeNull();
    cleanup();
    loads.loadInspection.mockResolvedValue(
      ok({ inspection: { ...both, replaced_answers: [] }, may: ALL })
    );
    await show(FinishPage({ params }));
    expect(sign()).toBeVisible();
  });

  it("stands beside the answer, also for who only reads", async () => {
    const name = "Fault to decide about: Edge lights";
    for (const write of [true, false]) {
      loads.loadInspection.mockResolvedValue(
        ok({ inspection: both, may: { ...ALL, write } })
      );
      await show(InspectionPage({ params }));
      const fault = within(screen.getByRole("region", { name }));
      expect(fault.getByText("Two lights out")).toBeVisible();
      cleanup();
    }
    loads.loadInspection.mockResolvedValue(
      ok({ inspection: { ...both, status: "finished" }, may: ALL })
    );
    await show(InspectionPage({ params }));
    expect(screen.queryByRole("region", { name })).toBeNull();
    // Only an inspection from before anybody had to decide can end like this.
    expect(screen.getByText(NOBODY)).toBeVisible();
  });

  const signed = async (by: object, extra: object = {}, persons = true) => {
    const cy = { answered_by: "u-cy", answered_by_name: "Cy" };
    const bo = { answered_by: "u-bo", answered_by_name: "Bo" };
    loads.loadInspection.mockResolvedValue(
      ok({
        inspection: {
          ...both,
          answers: [said("k-end", "pass", { ...bo, note: "Lit", ...by })],
          finished_at: DUE,
          replaced_answers: [
            said("k-cy", "fail", {
              ...cy,
              location: "Light 14",
              note: "Two lights out",
              severity: "high",
            }),
          ],
          result: "pass",
          signature_name: "Bo",
          status: "finished",
          ...extra,
        },
        may: { ...ALL, persons },
      })
    );
    await show(InspectionPage({ params }));
  };
  const before = () => {
    const name = "Reported before: Edge lights";
    return within(screen.getByRole("region", { name }));
  };

  it.each([
    ["counted", { seen_key: "k-cy" }],
    ["lay behind another answer", { seen_faults: ["k-cy"], seen_key: "k-x" }],
  ])("stays on the signed record when it %s", async (_, by) => {
    await signed(by);
    expect(screen.getByText(ALSO)).toBeVisible();
    expect(before().getByText(REPORTED)).toBeVisible();
    expect(before().getByText("Two lights out")).toBeVisible();
    expect(before().getByText("High, Light 14")).toBeVisible();
    expect(before().getByText(DECIDED)).toBeVisible();
    expect(before().getByText("Lit")).toBeVisible();
  });

  it("is told apart from a fault that somebody else found too", async () => {
    await signed({ result: "fail", seen_key: "k-cy" }, { result: "fail" });
    expect(before().getByText(AGAIN)).toBeVisible();
    expect(screen.queryByText(ALSO)).toBeNull();
    cleanup();
    // Whoever only adds a note to their own fault leaves one fault.
    const own = { answered_by: "u-cy", result: "fail", seen_key: "k-cy" };
    await signed(own, { result: "fail" });
    expect(screen.queryByText(REPORTED)).toBeNull();
  });

  it("says no more than that to who may not read about a person's work", async () => {
    const subject = { kind: "person_work", name: null, reference: null };
    await signed(
      { seen_key: "k-cy" },
      { started_by: "u-other", subject },
      false
    );
    expect(
      before().getByText(
        "A fault was reported here, and somebody decided about it."
      )
    ).toBeVisible();
    for (const hidden of [
      "Two lights out",
      "High, Light 14",
      REPORTED,
      DECIDED,
    ]) {
      expect(screen.queryByText(hidden)).toBeNull();
    }
    cleanup();
    // What they reported themselves they read in full, and not who decided.
    const mine = said("k-me", "fail", {
      answered_by: "u-me",
      answered_by_name: "Cy",
      note: "Two lights out",
    });
    await signed(
      { seen_key: "k-me" },
      { replaced_answers: [mine], started_by: "u-other", subject },
      false
    );
    expect(before().getByText(REPORTED)).toBeVisible();
    expect(before().getByText("Two lights out")).toBeVisible();
    expect(before().getByText(DECIDED_BY_NONE)).toBeVisible();
  });

  it("has its own words on the page before signing, without scripts", async () => {
    cookie.mockReturnValue({ value: "conflict.inspection-finish" });
    loads.loadInspection.mockResolvedValue(ok({ inspection: both, may: ALL }));
    await show(FinishPage({ params }));
    expect(screen.getByText("A fault waits")).toBeVisible();
    cleanup();
    loads.loadInspection.mockResolvedValue(ok({ inspection, may: ALL }));
    await show(FinishPage({ params }));
    expect(screen.getByText("Something changed")).toBeVisible();
    cookie.mockReset();
  });
});

describe("looking an inspection over before signing", () => {
  it("shows the reading or the choice of a fault, and ends each line once", async () => {
    const point = (key: string, extra: object) => ({
      ...criterion,
      key,
      label: key,
      ...extra,
    });
    const answer = (key: string, extra: object) => ({
      choice: null,
      client_key: key,
      criterion_key: key,
      location: null,
      note: null,
      number: null,
      photo_ids: [],
      result: "pass",
      text: null,
      ...extra,
    });
    loads.loadInspection.mockResolvedValue(
      ok({
        inspection: {
          ...inspection,
          answers: [
            answer("pressure", {
              immediate_action: "Closed the valve.",
              known_finding_id: "fnd_1",
              location: "Gate 2.",
              note: "Too high.",
              number: 9,
              result: "fail",
              severity: "medium",
            }),
            answer("surface", { choice: "Cracked", result: "fail" }),
            answer("birds", { note: "Near the gate.", text: "Ten egrets." }),
          ],
          sections: [
            {
              criteria: [
                point("pressure", { kind: "number", unit: "bar" }),
                point("surface", { kind: "choice" }),
                point("birds", { kind: "text" }),
              ],
              key: "all",
              title: "All",
            },
          ],
        },
        may: ALL,
      })
    );
    await show(FinishPage({ params }));
    const faults = within(screen.getByRole("region", { name: "Faults" }));
    expect(faults.getByText("9 bar")).toBeVisible();
    expect(faults.getByText("Medium, Gate 2.")).toBeVisible();
    expect(faults.getByText("Reported before")).toBeVisible();
    expect(faults.getByText("Done at once: Closed the valve.")).toBeVisible();
    expect(faults.getByText("Cracked")).toBeVisible();
    const rest = screen.getByRole("region", { name: "In order" });
    expect(within(rest).getByText("Ten egrets.")).toBeVisible();
    expect(within(rest).getByText("Near the gate.")).toBeVisible();
    expect(document.body.textContent).not.toContain("..");
  });
});

describe("a finished inspection", () => {
  const open = async (finding: object, extra: object = {}) => {
    const solved = {
      closed_at: DUE,
      closed_by_name: "Example Supervisor",
      closed_by_repairer: false,
      id: "fnd_1",
      repairer_unknown: false,
      severity: "high",
      status: "solved",
      title: "Light 14 out",
      ...finding,
    };
    loads.loadInspection.mockResolvedValue(
      ok({
        inspection: {
          ...inspection,
          findings: [solved],
          finished_at: DUE,
          signature_name: "Example Person",
          status: "finished",
          ...extra,
        },
        may: ALL,
      })
    );
    await show(InspectionPage({ params }));
  };

  it("says who solved a fault, and when the check on it is weak", async () => {
    await open({});
    expect(screen.getByText(CLOSED_BY)).toBeVisible();
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(screen.queryByText(SAME)).toBeNull();
    cleanup();
    await open({ repairer_unknown: true });
    expect(screen.getByText(UNKNOWN)).toBeVisible();
    cleanup();
    await open({ closed_by_repairer: true, repairer_unknown: true });
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(screen.getByText(SAME)).toBeVisible();
  });

  it("says that the place of a person's work is not shown", async () => {
    const subject = { kind: "person_work", name: null, reference: null };
    await open({}, { location: null, started_by: "u-other", subject });
    expect(screen.getByText(NO_PLACE)).toBeVisible();
    cleanup();
    await open({}, { started_by: "u-me", subject });
    expect(screen.queryByText(NO_PLACE)).toBeNull();
  });
});

describe("a pause and a correction", () => {
  const open = (extra: object, may: object = ALL) => {
    loads.loadInspection.mockResolvedValue(
      ok({ inspection: { ...inspection, ...extra }, may })
    );
    return show(InspectionPage({ params }));
  };
  const at = "/api/org/gaa/inspections/ins_0123456789abcdef";

  it("can be paused while it is under way, and takes no answer then", async () => {
    await open({});
    const pause = screen.getByRole("button", { name: "Pause the inspection" });
    expect(pause.closest("form")).toHaveAttribute("action", `${at}/pause`);
    cleanup();
    await open({ status: "paused" });
    expect(screen.queryByRole("button", { name: "In order" })).toBeNull();
    // FastAPI lets a paused one be finished, by somebody who may.
    expect(
      screen.getByRole("link", { name: "Look it over and finish" })
    ).toBeVisible();
    const again = screen.getByRole("button", {
      name: "Go on with the inspection",
    });
    expect(again.closest("form")).toHaveAttribute("action", `${at}/resume`);
    cleanup();
    await open({ status: "paused" }, { ...ALL, write: false });
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    await open({ status: "paused" }, { ...ALL, finish: false });
    expect(
      screen.queryByRole("link", { name: "Look it over and finish" })
    ).toBeNull();
  });

  const finished = {
    corrections: [
      {
        created_at: DUE,
        created_by_name: "Ada",
        criterion_key: "lights",
        id: "cor_1",
        text: "It was light 15.",
      },
      { created_at: DUE, criterion_key: null, id: "cor_2", text: "" },
    ],
    result: "pass",
    signature_name: "Bo",
    status: "finished",
  };

  it("shows what was corrected, by whom, and beside its point", async () => {
    await open(finished, { ...ALL, correct: false });
    const list = within(screen.getByRole("region", { name: "Corrections" }));
    expect(list.getByText("It was light 15.")).toBeVisible();
    expect(list.getByText("Edge lights")).toBeVisible();
    expect(list.getByText("The whole inspection")).toBeVisible();
    expect(list.getByText("Your role may not read the words.")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "There is a correction to this point" })
    ).toHaveAttribute("href", "#corrections");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("takes one more, about a point or the whole, with nothing chosen", async () => {
    await open({ ...finished, corrections: [] });
    const text = screen.getByLabelText("What was wrong, and what is right?");
    expect(text).toHaveValue("");
    expect(text.closest("form")).toHaveAttribute("action", `${at}/correction`);
    expect(screen.getByLabelText("Which point (optional)")).toHaveValue("");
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
  const finish = (answers: object[], may = ALL, extra: object = {}) => {
    loads.loadInspection.mockResolvedValue(
      ok({ inspection: { ...inspection, answers, ...extra }, may })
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

  it("says what a pause means for the end", async () => {
    await finish([], ALL, { status: "paused" });
    expect(screen.getByText(GO_ON_FIRST)).toBeVisible();
    cleanup();
    await finish([answer], ALL, { status: "paused" });
    expect(screen.queryByText(GO_ON_FIRST)).toBeNull();
    expect(screen.getByRole("textbox")).toBeVisible();
  });

  it("does not let somebody sign who may not", async () => {
    await finish([answer], { ...ALL, finish: false });
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
