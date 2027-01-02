import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { FactsList } from "@/components/facts-list";
import { ReauthNotice } from "@/components/reauth-notice";
import { requireSession } from "@/lib/session";
import { ExportForm } from "./export-form";

export const metadata: Metadata = { title: "Download your data" };
export const dynamic = "force-dynamic";

/** The same as the API's file says (`personal_export.py`); a test there holds them together. */
const IN_FILE = [
  "Your account details and your profile photo.",
  "The places you are signed in to now.",
  "The bookings, events, tickets and rewards that are linked to your account. For a business's record, what was made since it was linked to your account, or that you claimed.",
  "The organisations you belong to, and your current role in each.",
  "Your notification settings, and when you were sent which kind of notice.",
  "Each business that holds a record of you linked to your account, with the time it was linked.",
  "Your airport pass requests, as you typed them, with where each one stands and the reason given.",
  "The names of the mailing lists confirmed on your verified email address.",
];

const NOT_IN_FILE = [
  "Passwords, sign-in codes, authenticator secrets, recovery codes and session tokens. They are secrets, so they are never given out.",
  "Records your employer keeps, such as staff files, leave, pay, signed forms, read-and-sign receipts, staff training, the operations log, tickets about broken things, incident reports, safety cases and the hazard register. Staff: ask your HR team.",
  "A business's private notes about you, and the remarks its staff wrote about your bookings. Ask the business.",
  "Notes, names and reasons typed with a booking, and the name, phone and address a business has for you. The booking does not show which account typed them. Ask the business.",
  "Messages and data requests sent through a contact form, and request forms such as lost property or assistance. A form does not prove who typed the address, and a request is the record of the organisation asked. Ask Barrels Grenada, or the organisation you wrote to.",
  "The organisation's own records of its work, such as work orders, inspections, vehicles, keys, tenant handovers, visitor passes, how full a car park was, and security shifts and reports. They belong to the organisation or the employer. Your name can be in them because of the work, a key or a signature. Who recorded how full a car park was is removed after 90 days. Your own pass requests, with the reason given for each, are in your file. Staff: your HR team can help. Others: ask the organisation.",
  "Your saved stop, your check-ins and your undone check-ins on the staff bus, and the runs you drove. The staff bus keeps them in its own database, which this download does not read yet. Ask Barrels Grenada.",
  "Safety reports sent without signing in. Without a sign-in, a report does not show which account sent it. Ask the organisation.",
  "Mailing lists that are not confirmed, or that have ended. An address does not show who joined or left a list. Ask Barrels Grenada.",
  "Bookings and business records that are not linked to your account. Claim past bookings in My bookings, or ask the business.",
  "Bookings and business records from before the business's record was linked to your account, unless you claimed them. If we have no date for the link, none are in the file. Some older bookings that you claimed may be missing. Ask the business.",
  "What you paid for tickets or as a deposit, and refunds. Ask the organiser or the business.",
  "Files and records that belong to an organisation, and its billing. Ended roles show their end date. Removed staff roles without dates are missing. Ask the organisation.",
  "Visit records kept under your account number from your use of Events while signed in, such as the pages you opened. PostHog, the service we use to count visits, keeps them for us, and this download does not read them. Ask Barrels Grenada.",
  "Sign-ins that have ended, and usernames that were given back.",
  "Anything found only by an email address you have not verified. Verify it in the Account app, then download again.",
  "The words of a notice, and the codes on your tickets. You can read notices and show tickets in the app.",
  "Security and audit records, and the log of mail we sent. Ask Barrels Grenada.",
  "Reports and blocks that other people made about you, and our safety checks on your account. Ask Barrels Grenada.",
  "Who the other person is in a connection, a conversation, a gift or a block.",
];

/**
 * "Download your data" (#2921): what the file holds, what it does not and whom
 * to ask, then the two downloads. Signed-out visitors are sent to sign in.
 */
export default async function YourDataPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSession("/your-data");
  const { notice } = await searchParams;
  return (
    <AccountPage
      current="home"
      description="What the Barrels products hold about you, made when you ask. We keep no copy and send no link."
      title="Download your data"
    >
      <ReauthNotice value={notice} />
      <FactsList heading="What is in the file" items={IN_FILE} />
      <FactsList heading="What is not in it" items={NOT_IN_FILE} />
      <p className="text-muted-foreground text-sm">
        The file holds personal data, so keep it in a safe place. We tell you by
        email each time your data is downloaded.
      </p>
      <ExportForm />
    </AccountPage>
  );
}
