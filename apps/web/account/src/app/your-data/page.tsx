import type { Metadata } from "next";
import { AccountPage } from "@/components/account-page";
import { FactsList } from "@/components/facts-list";
import { requireSession } from "@/lib/session";
import { ExportForm } from "./export-form";

export const metadata: Metadata = { title: "Download your data" };
export const dynamic = "force-dynamic";

/** The same as the API's file says (`personal_export.py`); a test there holds them together. */
const IN_FILE = [
  "Your account details and your profile photo.",
  "The places you are signed in to now.",
  "The bookings, events, tickets and rewards that are linked to your account.",
  "The organisations you belong to, and your role in each.",
  "Your notification settings, and when you were sent which kind of notice.",
  "The contact record of each business that is linked to your account.",
  "Mailing lists and contact forms found by your verified email address.",
];

const NOT_IN_FILE = [
  "Passwords, sign-in codes, authenticator secrets, recovery codes and session tokens. They are secrets, so they are never given out.",
  "Records your employer keeps, such as staff files, leave, pay and signed forms. Staff: ask your HR team.",
  "A business's private notes about you, and notes it typed or imported with a booking. Ask the business.",
  "Bookings and business records that are not linked to your account. Claim past bookings in My bookings, or ask the business.",
  "Bookings and business records from before you changed your email address. Ask the business.",
  "What you paid for tickets or as a deposit, and refunds. Ask the organiser or the business.",
  "Files and records that belong to an organisation, and its billing. Ask the organisation.",
  "Sign-ins that have ended, and usernames that were given back.",
  "Anything found only by an email address you have not verified. Verify it in the Account app, then download again.",
  "The words of a notice, and the codes on your tickets.",
  "Security and audit records, and the log of mail we sent. Ask Barrels Grenada.",
  "Reports and blocks that other people made about you, and our safety checks on your account. Ask Barrels Grenada.",
  "Who the other person is in a connection, a conversation, a gift or a block.",
];

/**
 * "Download your data" (#2921): what the file holds, what it does not and whom
 * to ask, then the two downloads. Signed-out visitors are sent to sign in.
 */
export default async function YourDataPage() {
  await requireSession("/your-data");
  return (
    <AccountPage
      current="home"
      description="What the Barrels products hold about you, made when you ask. We keep no copy and send no link."
      title="Download your data"
    >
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
