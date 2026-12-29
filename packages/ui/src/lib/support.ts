import { sameEnvironment } from "./staging-address";

/**
 * The one Barrels Grenada support mailbox shown on public Barrels apps.
 * Every app links to it through this module; change it here only.
 * Show it where a person needs help (sign-in, errors, a contact or about page).
 * Parts that stand on every page, such as a footer, link `barrelsContactHref`.
 * Import from `@barrelsgd/ui/lib/support`.
 */
export const BARRELS_SUPPORT_EMAIL = "support@barrels.gd";

/** `mailto:` link target for `BARRELS_SUPPORT_EMAIL`. */
export const BARRELS_SUPPORT_HREF = `mailto:${BARRELS_SUPPORT_EMAIL}`;

/**
 * The Barrels contact page: a message form and the support mailbox. `own` is the
 * app's own address; an app on staging links to the staging copy.
 */
export const barrelsContactHref = (own: string | undefined) =>
  sameEnvironment("https://barrels.gd/contact/", own);
