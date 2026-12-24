export const SITE_NAME = "Grenada Airports Authority";

/** The public airport website: flights, parking, travel information. */
export const AIRPORT_SITE_URL = "https://mbia.barrels.gd";

export const CONTACT = {
  email: "gaa@gaa.gd",
  /** Business Development & Corporate Communications. */
  communicationsEmail: "bdcc@gaa.gd",
  phones: ["+1 (473) 444-4555", "+1 (473) 444-4155", "+1 (473) 444-4101"],
  fax: "+1 (473) 444-4838",
  address: [
    "Grenada Airports Authority",
    "Maurice Bishop International Airport",
    "Point Salines, St. George’s, Grenada",
  ],
} as const;

const NOT_DIALLED = /[^+\d]/gu;

/** "+1 (473) 444-4555" as a phone link. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(NOT_DIALLED, "")}`;
}
