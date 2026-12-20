import type { LetterEmailProps } from "./letter";
import { LetterEmail } from "./letter";

/**
 * The notice to existing Bookings businesses about the new price (#2898,
 * ADR-0065 amendment, `docs/operations/bookings-pricing-runbook.md`). It is the
 * personal `letter` with its words filled in from the price list, so the amounts
 * are never typed here: the caller passes the minor units it read from
 * `GET /billing/public/plans/bookings`. Nothing sends it automatically; the owner
 * triggers a send after reading the runbook.
 */

export interface BookingsPriceNoticeProps {
  baseMonthlyMinor: number;
  businessName: string;
  companyName: string;
  extraLoginMonthlyMinor: number;
  /** The day the first invoice at the new price is raised, already formatted. */
  firstInvoiceDate: string;
  planUrl: string;
  postalAddress: string;
  premiumMessagesIncluded: number;
  premiumMonthlyMinor: number;
  /** What the business pays today, in minor units (the old flat price). */
  previousMonthlyMinor: number;
  recipientFirstName: string;
  senderFirstName: string;
  /** The business's current staff logins (at least 1). */
  staffLogins: number;
  unsubscribeUrl?: string | null;
}

const POSITIVE_INTEGER_FIELDS = [
  "baseMonthlyMinor",
  "extraLoginMonthlyMinor",
  "premiumMonthlyMinor",
  "premiumMessagesIncluded",
  "previousMonthlyMinor",
  "staffLogins",
] as const;

const REQUIRED_TEXT = [
  "businessName",
  "companyName",
  "firstInvoiceDate",
  "planUrl",
  "postalAddress",
  "recipientFirstName",
  "senderFirstName",
] as const;

/** "XCD 20" or "XCD 12.50": whole amounts drop the cents. */
export function formatXcd(minor: number): string {
  const major = minor / 100;
  return `XCD ${Number.isInteger(major) ? String(major) : major.toFixed(2)}`;
}

/** Throws on the first missing or malformed field, like the other templates. */
export function checkBookingsPriceNoticeProps(
  props: Record<string, unknown>
): void {
  const missing = REQUIRED_TEXT.filter(
    (field) => typeof props[field] !== "string" || props[field] === ""
  );
  if (missing.length > 0) {
    throw new Error(`bookings-price-notice requires ${missing.join(", ")}`);
  }
  for (const field of POSITIVE_INTEGER_FIELDS) {
    const value = props[field];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`bookings-price-notice ${field} must be a whole number`);
    }
  }
  if ((props.staffLogins as number) < 1) {
    throw new Error("bookings-price-notice staffLogins must be at least 1");
  }
}

/** What this business pays under the new price, in minor units. */
export function newMonthlyMinor(props: BookingsPriceNoticeProps): number {
  return (
    props.baseMonthlyMinor +
    (props.staffLogins - 1) * props.extraLoginMonthlyMinor
  );
}

function yourPriceSentence(props: BookingsPriceNoticeProps): string {
  const before = formatXcd(props.previousMonthlyMinor);
  const after = formatXcd(newMonthlyMinor(props));
  const logins =
    props.staffLogins === 1
      ? "1 staff login"
      : `${props.staffLogins} staff logins`;
  if (newMonthlyMinor(props) === props.previousMonthlyMinor) {
    return `${props.businessName} has ${logins}, so your price stays ${after} a month.`;
  }
  return `${props.businessName} has ${logins}, so your monthly price changes from ${before} to ${after}.`;
}

/** The letter's props for one recipient. */
export function bookingsPriceNoticeLetter(
  props: BookingsPriceNoticeProps
): LetterEmailProps {
  const extra = formatXcd(props.extraLoginMonthlyMinor);
  return {
    companyName: props.companyName,
    emphasis: yourPriceSentence(props),
    paragraphs: [
      `From ${props.firstInvoiceDate}, Barrels Bookings has one new price: ${formatXcd(props.baseMonthlyMinor)} a month, plus ${extra} a month for each staff login after the first (front-desk logins count).`,
      "Everything Bookings does for you today stays in that price: email reminders, your brand colour and the waitlist. Nothing is taken away.",
      `Premium is optional, and adds ${formatXcd(props.premiumMonthlyMinor)} a month for new features: text and WhatsApp reminders (${props.premiumMessagesIncluded} messages a month included), full branding, more than one location, and marketing. You only pay for it if you choose it.`,
      "You can see your price, and what each option adds, on your Plan & billing page.",
    ],
    postalAddress: props.postalAddress,
    preview: yourPriceSentence(props),
    primary: { label: "See your plan", url: props.planUrl },
    recipientFirstName: props.recipientFirstName,
    senderFirstName: props.senderFirstName,
    subject: `Barrels Bookings pricing from ${props.firstInvoiceDate}`,
    unsubscribeUrl: props.unsubscribeUrl ?? null,
  };
}

export function BookingsPriceNoticeEmail(props: BookingsPriceNoticeProps) {
  return LetterEmail(bookingsPriceNoticeLetter(props));
}

export const PreviewProps = {
  baseMonthlyMinor: 2000,
  businessName: "Example Salon",
  companyName: "Barrels Grenada",
  extraLoginMonthlyMinor: 1000,
  firstInvoiceDate: "15 January 2027",
  planUrl: "https://bookings.example.test/studio/example-salon/plan",
  postalAddress: "Barrels Grenada, St. George's, Grenada",
  premiumMessagesIncluded: 200,
  premiumMonthlyMinor: 3000,
  previousMonthlyMinor: 3000,
  recipientFirstName: "Ann",
  senderFirstName: "Eugine",
  staffLogins: 3,
} satisfies BookingsPriceNoticeProps;

BookingsPriceNoticeEmail.PreviewProps = PreviewProps;

export default BookingsPriceNoticeEmail;
