import { describe, expect, it } from "vitest";
import {
  AT,
  aGrid,
  anAction,
  anInvestigation,
  anIssue,
  aRisk,
  EVERY_KEY,
  LATER,
  ME,
  OTHER,
} from "@/test/safety-fixtures";
import { seenPrint } from "./seen";
import { standing } from "./standing";
import { lateWords, likelihoodMeaning, localInput, whoFor } from "./words";
import {
  closeChecks,
  mayCloseAsNoRisk,
  missingBeforeApproval,
  rightsFrom,
} from "./work";

describe("words", () => {
  it("fills a date field with Grenada time", () => {
    expect(localInput("2026-12-24T01:05:00Z")).toBe("2026-12-23T21:05");
    expect(localInput(null)).toBe("");
  });

  it("names people, and never shows an id", () => {
    const who = whoFor(ME);
    expect(who(ME, "Test Me")).toBe("you");
    expect(who("x", "Test Person")).toBe("Test Person");
    expect(who("x", null)).toBe("a colleague");
  });

  it("counts late actions", () => {
    expect(lateWords(0)).toBe("0 actions late");
    expect(lateWords(1)).toBe("1 action late");
  });
});

describe("rightsFrom", () => {
  it("reads each right from its own key", () => {
    expect(rightsFrom("safety", EVERY_KEY)).toEqual({
      accept: true,
      approve: true,
      close: true,
      write: true,
    });
    expect(rightsFrom("safety", ["safety.cases.read"])).toEqual({
      accept: false,
      approve: false,
      close: false,
      write: false,
    });
  });

  it("takes no key of another programme, and no closing without writing", () => {
    expect(rightsFrom("safety", ["other.cases.write"]).write).toBe(false);
    expect(rightsFrom("safety", ["safety.cases.close"]).close).toBe(false);
  });
});

describe("what the issue says now", () => {
  it("names only what differs from what the person entered", () => {
    const issue = anIssue({ location: "Stand 3", title: "Mine" });
    expect(
      standing(issue, "details", {
        description: null,
        location: "Stand 2",
        occurred: null,
        title: "Mine",
      })
    ).toEqual([
      { label: "Place", text: "Stand 3" },
      { label: "Step", text: "Reported" },
    ]);
  });

  it("shows a why that somebody added, and one they emptied", () => {
    const issue = anIssue({ investigation: anInvestigation() });
    const labels = standing(issue, "whys", {
      root_cause: "No repaint schedule",
      why_steps: [],
    }).map((n) => n.label);
    expect(labels).toEqual(["Why 1: the question", "Why 1: the answer"]);
    expect(
      standing(anIssue(), "whys", { root_cause: "Mine", why_steps: [] })
    ).toEqual([{ label: "Root cause", text: "Empty" }]);
  });

  it("says so when both wrote the same", () => {
    const issue = anIssue({ investigation: anInvestigation() });
    expect(
      standing(issue, "whys", {
        root_cause: "No repaint schedule",
        why_steps: [{ answer: "It was faded", question: "Why was it missed?" }],
      })
    ).toEqual([{ label: "Now", text: "The same as what you entered." }]);
  });

  it("shows a new date to somebody who only reports progress", () => {
    const issue = anIssue({ actions: [anAction({ due_date: "2027-01-05" })] });
    expect(
      standing(issue, "action", { action: "caa_1", note: "Painted" })
    ).toContainEqual({ label: "To be done by", text: "5 Jan 2027" });
  });
});

describe("a risk after the measures that does not count any more", () => {
  const checks = (issue: Parameters<typeof closeChecks>[0]) =>
    closeChecks(issue).map((c) => c.done);
  const accepted = aRisk({ band: "acceptable" });

  it("is one from before the issue was opened again", () => {
    expect(
      checks(anIssue({ reopened_at: LATER, risk_assessments: [accepted] }))
    ).toEqual([true, false]);
    expect(
      checks(
        anIssue({
          reopened_at: LATER,
          risk_assessments: [
            aRisk({ band: "acceptable", created_at: "2026-12-23T00:00:00Z" }),
          ],
        })
      )
    ).toEqual([true, true]);
  });

  it("is one with a newer rating above acceptable", () => {
    const newer = (band: "acceptable" | "tolerable") =>
      anIssue({
        risk_assessments: [accepted, aRisk({ band, id: "b", kind: "initial" })],
      });
    expect(checks(newer("tolerable"))).toEqual([true, false]);
    expect(checks(newer("acceptable"))).toEqual([true, true]);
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

  it("changes when the factors change", () => {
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

  it("tells work that was opened again and done again from the first time", () => {
    const done = (done_at: string) =>
      anIssue({
        actions: [anAction({ done_at, done_by: OTHER, status: "done" })],
        status: "actions",
      });
    for (const part of ["action", "stage"] as const) {
      expect(seenPrint(done(AT), part, "caa_1")).not.toBe(
        seenPrint(done(LATER), part, "caa_1")
      );
    }
  });

  it("tells an investigation that was sent in twice from the first time", () => {
    const sent = (submitted_at: string) =>
      investigating({ status: "submitted", submitted_at, submitted_by: OTHER });
    for (const part of ["review", "stage"] as const) {
      expect(seenPrint(sent(AT), part)).not.toBe(seenPrint(sent(LATER), part));
    }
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
