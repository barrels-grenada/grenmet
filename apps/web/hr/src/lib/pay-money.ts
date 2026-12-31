/** Amounts and percentages as people type them, for the payroll forms. */

const PREFIX = /^(?:EC|XCD)?\$?\s*/iu;
const AMOUNT = /^\d{1,9}(?:\.\d{1,2})?$/u;
const PERCENT_SIGN = /\s*%$/u;
const PERCENT = /^\d{1,3}(?:\.\d{1,2})?$/u;
const TRAILING_ZEROS = /\.?0+$/u;
const COMMAS = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/u;

/**
 * An amount in cents ("1234.5", "EC$1,234.50", "$40"), or null when it is not one. A comma
 * counts only between thousands: "12,50" is refused, not read as 1250.
 */
export function parseMinor(input: string): number | null {
  const text = input.trim().replace(PREFIX, "");
  const plain = COMMAS.test(text) ? text.replaceAll(",", "") : text;
  if (!AMOUNT.test(plain)) {
    return null;
  }
  const [whole = "0", cents = ""] = plain.split(".");
  return Number(whole) * 100 + Number(cents.padEnd(2, "0"));
}

/** "6.25" percent as the fraction the API keeps ("0.0625"), or null outside 0 to 100. */
export function percentToFraction(input: string): string | null {
  const text = input.trim().replace(PERCENT_SIGN, "");
  if (!PERCENT.test(text) || Number(text) > 100) {
    return null;
  }
  return (Number(text) / 100).toFixed(4);
}

/** The fraction the API keeps as a percentage: "0.0625" reads "6.25%". */
export function percentWords(fraction: string): string {
  const text = (Number(fraction) * 100).toFixed(2);
  return `${text.replace(TRAILING_ZEROS, "")}%`;
}

/** A number as the API keeps it, without zeros at the end: "4.00" reads "4". */
export function plainNumber(value: string | null | undefined): string {
  return value ? String(Number(value)) : "?";
}
