/**
 * "Open Gmail" / "Open Outlook" on the code screen (#3087). Plain web links:
 * a phone hands them to the mail app when it is installed. They carry nothing
 * about the person, only the inbox address of the mail service.
 */
export interface MailLink {
  readonly href: string;
  readonly label: string;
}

const GMAIL: MailLink = {
  href: "https://mail.google.com/mail/u/0/#inbox",
  label: "Open Gmail",
};
const OUTLOOK: MailLink = {
  href: "https://outlook.live.com/mail/0/inbox",
  label: "Open Outlook",
};

const OUTLOOK_DOMAINS = new Set([
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
]);

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/** The inbox of the address, or null: a work or school address does not say
 * where its mail is, and a wrong button is worse than none. */
export function mailLinkFor(email: string): MailLink | null {
  const domain = email.split("@").pop()?.toLowerCase() ?? "";
  if (GMAIL_DOMAINS.has(domain)) return GMAIL;
  return OUTLOOK_DOMAINS.has(domain) ? OUTLOOK : null;
}
