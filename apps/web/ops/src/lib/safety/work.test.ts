import { describe, expect, it } from "vitest";
import {
  aGrid,
  anAction,
  anInvestigation,
  anIssue,
  aRisk,
  ME,
  OTHER,
} from "@/test/safety-fixtures";
import { seenPrint } from "./seen";
import {
  daysLeft,
  dueWords,
  grenadaToday,
  likelihoodMeaning,
  localInput,
} from "./words";
import {
  closeChecks,
  matches,
  mayCloseAsNoRisk,
  missingBeforeApproval,
  mostUrgentFirst,
  myWork,
} from "./work";

const TODAY = "2026-12-23";

describe("dates", () => {
  it("counts in Grenada days: an action due today is not late at 8 pm", () => {
    const evening = new Date("2026-12-24T00:30:00Z");
    expect(grenadaToday(evening)).toBe(TODAY);
    expect(daysLeft(TODAY, grenadaToday(evening))).toBe(0);
  });

  it("says how late or how soon in words", () => {
    expect(dueWords("2026-12-20", TODAY)).toBe("3 days late");
    expect(dueWords("2026-12-22", TODAY)).toBe("1 day late");
    expect(dueWords(TODAY, TODAY)).toBe("Due today");
    expect(dueWords("2026-12-24", TODAY)).toBe("Due tomorrow");
    expect(dueWords("2027-01-02", TODAY)).toBe("Due in 10 days");
    expect(dueWords("2027-03-02", TODAY)).toBe("Due 2 Mar 2027");
  });

  it("fills a date field with Grenada time", () => {
    expect(localInput("2026-12-24T01:05:00Z")).toBe("2026-12-23T21:05");
    expect(localInput(null)).toBe("");
  });
});

describe("myWork", () => {
  it("lists my open actions with the earliest date first, never a closed issue's", () => {
    const later = anAction({
      due_date: "2027-01-10",
      id: "b",
      owner_user_id: ME,
    });
    const late = anAction({
      due_date: "2026-12-01",
      id: "a",
      owner_user_id: ME,
    });
    const { actions } = myWork(
      [
        anIssue({ actions: [later, anAction()], status: "actions" }),
        anIssue({ actions: [late], status: "actions" }),
        anIssue({ actions: [late], status: "closed" }),
      ],
      ME
    );
    expect(actions.map((a) => a.action.id)).toEqual(["a", "b"]);
  });

  it("never offers a decision on the person's own work", () => {
    const issue = (by: string) =>
      anIssue({
        actions: [anAction({ owner_user_id: by, status: "done" })],
        investigation: anInvestigation({
          status: "submitted",
          submitted_by: by,
        }),
        risk_assessments: [aRisk({ assessed_by: by })],
        status: "investigating",
      });
    expect(myWork([issue(ME)], ME).decisions).toEqual([]);
    expect(myWork([issue(OTHER)], ME).decisions.map((d) => d.kind)).toEqual([
      "approve",
      "accept",
      "verify",
    ]);
  });

  it("asks for acceptance only of the latest tolerable risk", () => {
    const old = aRisk();
    const now = aRisk({ band: "acceptable", id: "car_2" });
    expect(
      myWork([anIssue({ risk_assessments: [old, now] })], ME).decisions
    ).toEqual([]);
  });

  it("shows an investigation that came back to its sender", () => {
    const back = anIssue({
      investigation: anInvestigation({
        return_reason: "Name the vehicle",
        submitted_by: ME,
      }),
      status: "investigating",
    });
    expect(myWork([back], ME).returned).toEqual([back]);
    expect(myWork([back], OTHER).returned).toEqual([]);
  });
});

describe("the list", () => {
  const item = (id: string, over: Parameters<typeof anIssue>[0]) => {
    const detail = anIssue({ id, ...over });
    return { detail, issue: detail };
  };
  const calm = item("calm", {
    risk_assessments: [aRisk({ band: "acceptable" })],
  });
  const severe = item("severe", {
    risk_assessments: [aRisk({ band: "intolerable", kind: "initial" })],
  });
  const late = item("late", {
    actions: [anAction({ due_date: "2026-12-01" })],
    risk_assessments: [aRisk({ band: "acceptable" })],
  });
  const unread = { detail: null, issue: anIssue({ id: "unread" }) };

  it("puts late actions first, then the highest risk", () => {
    expect(
      mostUrgentFirst([calm, unread, severe, late], TODAY).map(
        (i) => i.issue.id
      )
    ).toEqual(["late", "severe", "unread", "calm"]);
  });

  it("filters by risk now, and never guesses for an issue it could not read", () => {
    expect(matches(severe, { level: "intolerable" })).toBe(true);
    expect(matches(calm, { level: "intolerable" })).toBe(false);
    expect(matches(item("x", {}), { level: "none" })).toBe(true);
    expect(matches(unread, { level: "none" })).toBe(false);
    expect(matches(unread, {})).toBe(true);
  });
});

describe("an issue rated again after it was opened again", () => {
  const again = anIssue({
    risk_assessments: [
      aRisk({ band: "acceptable" }),
      aRisk({ band: "intolerable", id: "car_2", kind: "initial" }),
    ],
    status: "assessing",
  });
  const item = { detail: again, issue: again };

  it("stands at its newest level, in the filter and in the order", () => {
    const calm = anIssue({
      created_at: "2026-12-22T12:00:00Z",
      id: "calm",
      risk_assessments: [aRisk({ band: "tolerable" })],
    });
    expect(matches(item, { level: "intolerable" })).toBe(true);
    expect(matches(item, { level: "acceptable" })).toBe(false);
    expect(
      mostUrgentFirst([{ detail: calm, issue: calm }, item], TODAY)[0]
    ).toBe(item);
  });

  it("does not call the older risk after the measures done, or ask to accept it", () => {
    expect(closeChecks(again).map((c) => c.done)).toEqual([true, false]);
    const older = anIssue({
      risk_assessments: [aRisk(), aRisk({ id: "car_2", kind: "initial" })],
    });
    expect(myWork([older], ME).decisions).toEqual([]);
  });
});

describe("closing", () => {
  const states = (issue: Parameters<typeof closeChecks>[0]) =>
    closeChecks(issue).map((c) => c.done);

  it("needs every action checked and the risk after the measures settled", () => {
    expect(states(anIssue())).toEqual([true, false]);
    expect(states(anIssue({ risk_assessments: [aRisk()] }))).toEqual([
      true,
      false,
    ]);
    expect(
      states(
        anIssue({
          actions: [anAction({ status: "done" })],
          risk_assessments: [
            aRisk({ accepted_at: "2026-12-21T00:00:00Z", accepted_by: ME }),
          ],
        })
      )
    ).toEqual([false, true]);
    expect(
      states(anIssue({ risk_assessments: [aRisk({ band: "intolerable" })] }))
    ).toEqual([true, false]);
  });

  it("offers no-risk closing only while nothing above acceptable was rated", () => {
    expect(mayCloseAsNoRisk(anIssue())).toBe(true);
    expect(mayCloseAsNoRisk(anIssue({ risk_assessments: [aRisk()] }))).toBe(
      false
    );
  });
});

describe("before approval", () => {
  it("names what is missing", () => {
    expect(missingBeforeApproval(anIssue())).toEqual([
      "what happened",
      "at least one why",
      "the root cause",
    ]);
    expect(
      missingBeforeApproval(
        anIssue({
          investigation: anInvestigation({
            why_steps: [{ answer: "", question: "Why?" }],
          }),
        })
      )
    ).toEqual(["an answer to every why"]);
    expect(
      missingBeforeApproval(anIssue({ investigation: anInvestigation() }))
    ).toEqual([]);
  });
});

describe("seenPrint", () => {
  const investigating = (over: Parameters<typeof anInvestigation>[0] = {}) =>
    anIssue({ investigation: anInvestigation(over), status: "investigating" });

  it("changes when the factors change, which updated_at does not show", () => {
    const factor = {
      category: "training" as const,
      id: "cfa_0000000000000001",
      is_active: true,
      name: "Training",
    };
    expect(seenPrint(investigating(), "factors")).not.toBe(
      seenPrint(investigating({ contributing_factors: [factor] }), "factors")
    );
  });

  it("lets two people work on different parts", () => {
    expect(seenPrint(investigating(), "happened")).toBe(
      seenPrint(investigating({ root_cause: "Something else" }), "happened")
    );
    expect(seenPrint(investigating(), "review")).not.toBe(
      seenPrint(investigating({ root_cause: "Something else" }), "review")
    );
  });

  it("does not take the first save of an investigation for a colleague's change", () => {
    const none = anIssue({ status: "investigating" });
    const first = investigating({ root_cause: null, why_steps: [] });
    expect(seenPrint(none, "whys")).toBe(seenPrint(first, "whys"));
    expect(seenPrint(none, "factors")).toBe(seenPrint(first, "factors"));
    expect(seenPrint(none, "happened")).not.toBe(seenPrint(first, "happened"));
  });

  it("follows one action, not its neighbours", () => {
    const with2 = (note: string) =>
      anIssue({
        actions: [anAction(), anAction({ id: "caa_2", progress_note: note })],
      });
    expect(seenPrint(with2("a"), "action", "caa_1")).toBe(
      seenPrint(with2("b"), "action", "caa_1")
    );
    expect(seenPrint(with2("a"), "action", "caa_2")).not.toBe(
      seenPrint(with2("b"), "action", "caa_2")
    );
  });
});

it("gives no meaning of ours to an organisation's own grid", () => {
  expect(likelihoodMeaning(aGrid(), 5)).toContain("many times");
  expect(likelihoodMeaning({ ...aGrid(), custom: true }, 5)).toBeUndefined();
});
