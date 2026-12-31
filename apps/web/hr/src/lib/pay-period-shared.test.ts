import { describe, expect, it } from "vitest";
import { issueBlockers } from "@/lib/pay-issue-blockers";
import {
  isPayFile,
  lineOrigin,
  quantityWords,
  suggestStart,
} from "@/lib/pay-period-shared";

const MONTHLY = {
  anchor_date: null,
  frequency: "MONTHLY" as const,
  id: "m",
};
const FORTNIGHTLY = {
  anchor_date: "2027-01-08",
  frequency: "FORTNIGHTLY" as const,
  id: "f",
};
const PERIODS = [
  { calendar_id: "m", end_date: "2026-12-31" },
  { calendar_id: "m", end_date: "2026-11-30" },
  { calendar_id: "f", end_date: "2027-02-28" },
];

describe("the suggested first day", () => {
  it("follows the latest period of the same calendar", () => {
    expect(suggestStart(MONTHLY, PERIODS, "2026-12-31")).toBe("2027-01-01");
    expect(suggestStart(FORTNIGHTLY, PERIODS, "2026-12-31")).toBe("2027-03-01");
  });

  it("starts from the calendar when it has no period", () => {
    expect(suggestStart(MONTHLY, [], "2026-12-31")).toBe("2026-12-01");
    expect(suggestStart(FORTNIGHTLY, [], "2026-12-31")).toBe("2027-01-08");
  });
});

it("writes quantities by their unit and keeps what it cannot read", () => {
  expect(quantityWords("7.5", "HOURS")).toBe("7.50 hours");
  expect(quantityWords("2.00", "COUNT")).toBe("2");
  expect(quantityWords("", "HOURS")).toBe("");
});

it("knows only its own files", () => {
  expect(isPayFile("bank")).toBe(true);
  expect(isPayFile("toString")).toBe(false);
});

const PERSON = {
  deductions: [{ category: "INCOME_TAX" }],
  shortfall_minor: 0,
  unpriced_line_count: 0,
};

function blockers(
  summary: Record<string, unknown> = {},
  detail: Record<string, unknown> = {},
  canApprove = true
) {
  return issueBlockers({
    canApprove,
    detail: {
      period: { status: "APPROVED" },
      prepared_by_caller: false,
      ...detail,
    } as never,
    summary: {
      blocking_tables: [],
      employees: [PERSON],
      issue_approved_at: null,
      ...summary,
    } as never,
  }).map((blocker) => blocker.message);
}

describe("what stops the approval for issue", () => {
  it("finds nothing when all is in order, or when it is issued", () => {
    expect(blockers()).toEqual([]);
    expect(
      blockers({ issue_approved_at: "2027-01-01T00:00:00Z" }, {}, false)
    ).toEqual([]);
  });

  it("names every reason", () => {
    expect(
      blockers(
        {
          blocking_tables: ["PAYE"],
          employees: [
            { deductions: [], shortfall_minor: 5, unpriced_line_count: 2 },
          ],
        },
        { period: { status: "OPEN" }, prepared_by_caller: true },
        false
      )
    ).toEqual([
      "The hours of this period are not approved yet.",
      "You prepared this period, so you cannot approve its pay.",
      "The PAYE table is still provisional.",
      "Deductions are more than gross pay for 1 person.",
      "2 pay lines have no rate.",
      "No income tax or social insurance was worked out.",
      "You do not have the payroll approval permission.",
    ]);
  });
});

describe("lineOrigin", () => {
  it.each([
    ["COMPUTED", "attendance", "From attendance"],
    ["COMPUTED", "basic_pay", "Worked out"],
    ["MANUAL", "manual", "Entered by hand"],
    ["REVERSAL", "attendance", "Reversal"],
  ] as const)("names a %s line of %s", (line_kind, source_type, words) => {
    expect(lineOrigin({ line_kind, source_type })).toBe(words);
  });
});
