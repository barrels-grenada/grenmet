/** The word the person types to confirm. Shown on the page, checked on the server too. */
export const DELETE_CONFIRMATION = "DELETE";

/** The API's stable code for "confirm it's you first" (a sign-in and confirmation older than 10 minutes). */
export const RECENT_SIGN_IN_REQUIRED_CODE = "recent_sign_in_required";

/** Form field names, shared by the form and the server action. */
export const CONFIRM_FIELD = "confirmation";
export const ERASE_FIELD = "erase_business_contacts";
/** The days to restore that the page promised: the API refuses when they changed. */
export const DAYS_FIELD = "restore_days";

/**
 * What the form shows after a try. A successful deletion never comes back as a
 * state: the action redirects to the public `/account-deleted` page.
 */
export type DeleteAccountState =
  | { readonly status: "idle" }
  | { readonly status: "error"; readonly message: string }
  | {
      /** The sign-in is too old: show "Confirm it's you" on the page (#3083). */
      readonly status: "reauth";
      readonly message: string;
      /** The proof this account needs: a password or an emailed code, and a code from the app. */
      readonly hasPassword: boolean;
      readonly twoStep: boolean;
    };

/** What "Confirm it's you" came to. Never carries anything but a sentence. */
export type ConfirmResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** No answer came, which is not the same as "not deleted". */
export const DELETE_UNKNOWN =
  "We got no answer, so we do not know if your account was deleted. Look for an email from us first. If none comes in a few minutes, reload this page and try again.";

export const DELETE_IDLE: DeleteAccountState = { status: "idle" };

/** Exact, after trimming spaces: "delete" or "DELETE it" do not count. */
export function isDeleteConfirmed(typed: string): boolean {
  return typed.trim() === DELETE_CONFIRMATION;
}

/**
 * What deleting does first while an account can be restored (#5140). It follows
 * `auth/closures.py` in the API: change both together.
 */
export function closingFacts(days: number): readonly string[] {
  return [
    "Your account closes at once and you are signed out on every device. Nobody can sign in to it, and other people no longer see your profile, photo or username.",
    `For ${days} days you can bring it back, with your details as they were. You can also download your data until the final date. We email you that date and the way back, and we write again shortly before that date.`,
    "In that time you get no newsletters. Weather warnings by email keep coming until the final date, if you signed up for them. A business still writes to you about a booking you already made, so cancel first what you no longer want.",
    "Access that others gave you ends today and does not come back by itself: staff roles, app access and organisations that have another owner. Open reward redemption codes are cancelled.",
    "If you take bookings as a business that has no other owner, it stops taking new ones until you restore your account.",
    "After the final date we remove your details for good, as listed below. You can also ask for that sooner, from the link in the email.",
  ];
}

/** What is removed when the account is deleted (ADR-0058 section 7). */
export const REMOVED = [
  "Your name, email address, phone number, address, date of birth and photo on this account. It is closed and cannot be signed in to again.",
  "Every sign-in on every device, your password, passkeys, two-step sign-in and recovery codes, and Google sign-in.",
  "Your roles, app access and organisation memberships. Invitations sent to you are withdrawn.",
  "Your notifications and notification preferences, your name in the notices that colleagues got about your requests, and any mailing list you joined.",
  "Your Events profile, the events you saved or said you would go to, and the text of your messages.",
  "Your name on leaderboards, and open reward redemption codes.",
  "The signature you saved for work forms. Forms you already signed keep it, and keep what was written in them, such as a phone number or address on a leave or permit form.",
] as const;

/**
 * What is kept, and why. This names every place that keeps something: the API's own list
 * of these places is held against these sentences (`test_deletion_page_words.py`).
 */
export const KEPT = [
  "An anonymous record that the account existed, so bookings, tickets, rewards and the audit trail stay consistent. It carries no name, email or phone number.",
  "Each business you booked or bought from keeps its own record of you, no longer linked to your account, unless you ask below for those records to be erased too. A business you worked for keeps your name in its own list of staff.",
  "A record that you agreed to our Terms and Privacy Notice: which version, and when. It is linked only to the anonymous account record, carries no name, email or phone number, and is our proof of the agreement.",
  "If you worked for an organisation on Barrels: its employment, pay, leave, attendance, training, permit and document records, which the law or your employer requires. Your date of birth and the addresses in them are kept with them for six years after the employment ended; phone numbers and your roster name are removed. A parking permit keeps the name of whoever collected the decal, unless it is your name as on this account. Documents you confirmed at work keep your name, as proof that you were told.",
  "What an organisation keeps in its own files and notes stays as it was written, also where it names you: an uploaded list such as a roster, a log entry, a report, a note from a check on who has access, or the reason typed for an invitation to manage Barrels itself.",
  "Your name on what you wrote for the weather service: articles, also those that were not published, and older forecasts. Newer forecasts, and the entries you made in a log, no longer show who wrote them.",
  "A message or a data request you sent through a contact form, with the name and address you typed, for 24 months.",
  "A request you sent through a form on an organisation's website, such as an airport's, if the address you typed is not the confirmed address of this account. Also what was written about a found item that was handed over without a request, or not yet. Each is removed when the time that organisation keeps it has passed.",
  "Your email address, if a mail to it came back or was reported as spam, so that we do not write to it again.",
  "A report you made on Events about a person or an event, with the words you wrote. It stays so that the report can still be checked. An event you suggested stays without your name.",
  "Copies that end by themselves: for a day in our record of recent requests; for up to 90 days in our list of sent mail, an address you used earlier and the subject of a mail to somebody else that names you; for 90 days an ended invitation to manage Barrels itself, with your address; and in our backups until each one expires.",
] as const;
