/**
 * The one Barrels Grenada support mailbox shown on public Barrels apps.
 * Every app links to it through this module; change it here only.
 * Show it where a person needs help (sign-in, errors, a contact or about page).
 * Parts that stand on every page, such as a footer, link `BARRELS_CONTACT_HREF`.
 * Import from `@barrelsgd/ui/lib/support`.
 */
export const BARRELS_SUPPORT_EMAIL = "support@barrels.gd";

/** `mailto:` link target for `BARRELS_SUPPORT_EMAIL`. */
export const BARRELS_SUPPORT_HREF = `mailto:${BARRELS_SUPPORT_EMAIL}`;

/** The Barrels contact page: a message form and the support mailbox. */
export const BARRELS_CONTACT_HREF = "https://barrels.gd/contact/";
