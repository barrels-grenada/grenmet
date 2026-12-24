/**
 * The parts of the weather homepage that an editor can hide in the CMS ("Hide homepage
 * sections"), in the order of the page. The CMS offers this list and the weather site asks
 * for the same keys, so a section cannot be offered there and stay on the page here. The
 * CMS stores the keys: renaming one needs a migration there.
 */
export const HOME_SECTIONS = [
  { label: "Weather now", value: "weather-now" },
  { label: "From the Desk", value: "desk" },
  { label: "News", value: "stories" },
  { label: "Questions about the weather", value: "questions" },
  { label: "Discover", value: "discover" },
  { label: "Report write-ups (in From the Desk)", value: "reports" },
  { label: "Plan your week (card in From the Desk)", value: "explore-today" },
  { label: "Grenada in data", value: "grenada-in-data" },
] as const;

export type HomeSectionKey = (typeof HOME_SECTIONS)[number]["value"];
