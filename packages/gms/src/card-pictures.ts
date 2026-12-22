/**
 * The weather homepage cards that take a standing picture from the CMS
 * ("Card pictures"). A picture belongs to a kind of card, not to one issue, so
 * it stays when the next issue goes out. The CMS builds its fields from this
 * list and the weather site reads the same keys.
 */
export const CARD_PICTURE_KINDS = [
  { key: "briefing", label: "Forecast" },
  { key: "marine", label: "Marine Forecast" },
  { key: "outlook", label: "Tropical Weather Outlook" },
  { key: "climate", label: "Climate Bulletin" },
  { key: "week", label: "Plan your week" },
] as const;

export type CardPictureKind = (typeof CARD_PICTURE_KINDS)[number]["key"];
