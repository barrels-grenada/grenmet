import { expect, it } from "vitest";
import {
  deductionWords,
  enrolmentWords,
  schemeWords,
  taxWords,
} from "./pay-table-words";

const DATES = { effective_from: "2027-01-01", effective_to: null };

it("reads a tax table with the width of every band", () => {
  expect(
    taxWords({
      ...DATES,
      annual_allowance_minor: 3_600_000,
      bands: [
        { rate: "0.2800", sort_order: 2, width_minor: null },
        { rate: "0.1000", sort_order: 1, width_minor: 2_400_000 },
      ],
      deduct_social_insurance: false,
    } as never)
  ).toBe(
    "Annual allowance XCD 36,000.00. Bands: 10% on the first XCD 24,000.00, 28% on the rest. From 1 January 2027."
  );
});

it("reads a social insurance table", () => {
  expect(
    schemeWords({
      ...DATES,
      effective_to: "2027-12-31",
      employee_rate: "0.0625",
      employer_rate: "0.0700",
      monthly_ceiling_minor: 500_000,
      weekly_ceiling_minor: 125_000,
    } as never)
  ).toBe(
    "Employee 6.25%, employer 7%. Ceilings XCD 5,000.00 a month, XCD 1,250.00 a week. 1 January 2027 to 31 December 2027."
  );
});

it.each([
  [
    { employee_rate: "0.0100", employer_rate: "0", kind: "PERCENT_OF_BASIC" },
    "Percent of basic pay: employee 1%, employer 0%.",
  ],
  [
    { employee_amount_minor: 2500, kind: "FIXED" },
    "Fixed amount: employee XCD 25.00.",
  ],
  [
    { employee_share: "0.5000", kind: "SPLIT_PREMIUM", premium_minor: 9000 },
    "Premium split between employee and employer: premium XCD 90.00, employee pays 50%.",
  ],
])("tells what a deduction takes", (type, words) => {
  expect(
    deductionWords({ ...DATES, ...type, requires_authorisation: true } as never)
  ).toBe(
    `${words} Needs the employee's authorisation first. From 1 January 2027.`
  );
});

it("tells a person's own amount only when there is one that is taken", () => {
  const own = { ...DATES, employee_amount_minor: 15_050 } as never;
  expect(enrolmentWords(own, "FIXED")).toBe("XCD 150.50. From 1 January 2027.");
  expect(enrolmentWords(own, "PERCENT_OF_BASIC")).toBe(
    "Own amount XCD 150.50, not used for this kind of deduction. From 1 January 2027."
  );
  expect(
    enrolmentWords({ ...DATES, employee_amount_minor: null } as never, "FIXED")
  ).toBe("From 1 January 2027.");
});
