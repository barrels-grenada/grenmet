import type {
  DeductionKind,
  DeductionTypePublic,
  EmployeeDeductionPublic,
  PayItemPublic,
  SocialInsuranceSchemePublic,
  TaxTablePublic,
} from "@barrelsgd/api-client";
import { formatMinorAmount, formatRecordDate } from "@/lib/my-record-format";
import { percentWords } from "@/lib/pay-money";

/**
 * Pay tables in words. Whoever confirms a table goes by these lines, so every figure that
 * changes somebody's pay is in them.
 */

export const DEDUCTION_KIND: Record<DeductionKind, string> = {
  FIXED: "Fixed amount",
  PERCENT_OF_BASIC: "Percent of basic pay",
  PERCENT_OF_GROSS: "Percent of gross pay",
  SPLIT_PREMIUM: "Premium split between employee and employer",
};

/** The kinds of table that somebody confirms, as the API names them. */
export const TABLE_KINDS = ["tax", "social-insurance", "deduction"] as const;
export type TableKind = (typeof TABLE_KINDS)[number];

export function isTableKind(value: string): value is TableKind {
  return (TABLE_KINDS as readonly string[]).includes(value);
}

function money(minor: number | null | undefined): string {
  return minor === null || minor === undefined
    ? "not set"
    : formatMinorAmount(minor, "XCD");
}

export function datesWords(from: string, to?: string | null): string {
  return to
    ? `${formatRecordDate(from)} to ${formatRecordDate(to)}`
    : `From ${formatRecordDate(from)}`;
}

type Band = NonNullable<TaxTablePublic["bands"]>[number];

/** "10% on the first XCD 24,000.00", so that widths are read as well as rates. */
function bandWords(band: Band, index: number, bands: Band[]): string {
  const rate = percentWords(band.rate);
  if (band.width_minor === null || band.width_minor === undefined) {
    if (index < bands.length - 1) {
      return `${rate} (no width set)`;
    }
    return bands.length === 1 ? `${rate} on everything` : `${rate} on the rest`;
  }
  return `${rate} on the ${index === 0 ? "first" : "next"} ${money(band.width_minor)}`;
}

export function taxWords(table: TaxTablePublic): string {
  const bands = [...(table.bands ?? [])].sort(
    (a, b) => a.sort_order - b.sort_order
  );
  const social = table.deduct_social_insurance
    ? " Social insurance is taken off first."
    : "";
  return `Annual allowance ${money(table.annual_allowance_minor)}. Bands: ${
    bands.map(bandWords).join(", ") || "none"
  }.${social} ${datesWords(table.effective_from, table.effective_to)}.`;
}

export function schemeWords(scheme: SocialInsuranceSchemePublic): string {
  const fortnight =
    scheme.fortnightly_ceiling_minor === null ||
    scheme.fortnightly_ceiling_minor === undefined
      ? ""
      : `, ${money(scheme.fortnightly_ceiling_minor)} a fortnight`;
  return `Employee ${percentWords(scheme.employee_rate)}, employer ${percentWords(scheme.employer_rate)}. Ceilings ${money(scheme.monthly_ceiling_minor)} a month, ${money(scheme.weekly_ceiling_minor)} a week${fortnight}. ${datesWords(scheme.effective_from, scheme.effective_to)}.`;
}

/** What is taken, for each way of working a deduction out. */
function shareWords(type: DeductionTypePublic): string {
  if (type.kind === "FIXED") {
    const employer = type.employer_amount_minor
      ? `, employer ${money(type.employer_amount_minor)}`
      : "";
    return `employee ${money(type.employee_amount_minor)}${employer}`;
  }
  if (type.kind === "SPLIT_PREMIUM") {
    return `premium ${money(type.premium_minor)}, employee pays ${percentWords(type.employee_share ?? "0")}`;
  }
  return `employee ${percentWords(type.employee_rate ?? "0")}, employer ${percentWords(type.employer_rate ?? "0")}`;
}

export function deductionWords(type: DeductionTypePublic): string {
  const authorised = type.requires_authorisation
    ? "Needs the employee's authorisation first."
    : "No authorisation needed.";
  return `${DEDUCTION_KIND[type.kind] ?? type.kind}: ${shareWords(type)}. ${authorised} ${datesWords(type.effective_from, type.effective_to)}.`;
}

/** The basic salary is paid from somebody's basic pay; a rate for it would never count. */
export function takesItemRate({ method }: Pick<PayItemPublic, "method">) {
  return method !== "BASIC_SALARY";
}

/** The API takes somebody's own amount for a fixed deduction only. */
export function takesOwnAmount(kind: DeductionKind | undefined): boolean {
  return kind === "FIXED";
}

function ownWords(
  { employee_amount_minor: amount }: EmployeeDeductionPublic,
  kind: DeductionKind | undefined
): string {
  if (amount === null || amount === undefined) {
    return "";
  }
  return kind && !takesOwnAmount(kind)
    ? `Own amount ${money(amount)}, not used for this kind of deduction. `
    : `${money(amount)}. `;
}

/**
 * When a deduction of one person is taken, and how much when it is their own amount.
 * `kind` is how the deduction is worked out, when it is known.
 */
export function enrolmentWords(
  row: EmployeeDeductionPublic,
  kind?: DeductionKind
): string {
  return `${ownWords(row, kind)}${datesWords(row.effective_from, row.effective_to)}.`;
}
