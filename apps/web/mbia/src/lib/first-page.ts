/**
 * What the first page says about the airport and about Grenada. The airport facts
 * come from content/ (dine, shopping, travel tips, health, lounge and fast track
 * pages); `first-page-facts.test.ts` fails when one of those pages changes.
 * A name on which two of those pages disagree stays out until the airport settles it.
 */

export type Place = "after" | "arrivals" | "before";

export type DirectoryIcon =
  | "bag"
  | "car"
  | "eat"
  | "first-aid"
  | "mail"
  | "shop";

export interface DirectoryEntry {
  href: string;
  icon: DirectoryIcon;
  text: string;
  title: string;
}

export const DIRECTORY: readonly {
  entries: readonly DirectoryEntry[];
  image: string;
  imageAlt: string;
  place: Place;
  title: string;
}[] = [
  {
    place: "before",
    title: "Before security",
    image: "/images/dining.webp",
    imageAlt: "A traveller with a drink and a phone at a café table",
    entries: [
      {
        icon: "eat",
        title: "Eat and drink",
        text: "Rituals Coffee House, Skyline Café, Ants Nest and a bar",
        href: "/at-the-airport/dine",
      },
      {
        icon: "shop",
        title: "Shop",
        text: "Tambran by Tamara, Grenada to Go",
        href: "/at-the-airport/shopping",
      },
    ],
  },
  {
    place: "after",
    title: "After security",
    image: "/images/shopping.webp",
    imageAlt: "Shops in the departure hall",
    entries: [
      {
        icon: "eat",
        title: "Eat and drink",
        text: "Spice Isle Coffee, First Class Restaurant and a sports bar",
        href: "/at-the-airport/dine",
      },
      {
        icon: "shop",
        title: "Shop",
        text: "Spices, chocolate, rum, jewellery and duty-free",
        href: "/at-the-airport/shopping",
      },
    ],
  },
  {
    place: "arrivals",
    title: "Arrivals",
    image: "/images/baggage-claim.webp",
    imageAlt: "A traveller lifts a suitcase from the baggage belt",
    entries: [
      {
        icon: "car",
        title: "Taxis and car rental",
        text: "Just outside the Arrivals Hall, with the tour operators",
        href: "/travel/ground-transportation",
      },
      {
        icon: "bag",
        title: "Red Caps",
        text: "Porters in the Baggage Reclaim Hall take your bags to your car",
        href: "/travel/travel-tips-faqs",
      },
      {
        icon: "first-aid",
        title: "First aid",
        text: "The Nurses Station is in the Arrivals Hall",
        href: "/travel/health-safety-protocols",
      },
      {
        icon: "shop",
        title: "Duty-free",
        text: "One more shop, in the Baggage Reclaim Hall",
        href: "/at-the-airport/shopping",
      },
      {
        icon: "mail",
        title: "Post a card",
        text: "There is a mailbox in the arrivals concourse",
        href: "/travel/travel-tips-faqs",
      },
    ],
  },
];

/** Prices for one adult. */
export const PREMIUM_SERVICES = [
  {
    title: "Fast Track",
    text: "We take you through check-in, immigration and security, to the lounge.",
    price: "US$35",
    href: "/at-the-airport/fast-track-meet-greet",
  },
  {
    title: "Meet and Greet",
    text: "We meet you with your name on a sign and walk you to your transport.",
    price: "US$45",
    href: "/at-the-airport/fast-track-meet-greet",
  },
  {
    title: "Executive Lounge",
    text: "Three hours with drinks, snacks and Wi-Fi, with any airline or ticket.",
    price: "US$30",
    href: "/at-the-airport/executive-lounge",
  },
] as const;

export type ServiceIcon =
  | "assistance"
  | "baggage"
  | "customs"
  | "family"
  | "lost"
  | "passport"
  | "pets"
  | "wifi";

export const GOOD_TO_KNOW: readonly {
  href: string;
  icon: ServiceIcon;
  text: string;
  title: string;
}[] = [
  {
    icon: "wifi",
    title: "Free Wi-Fi",
    text: "Choose “Digicel Wi-Fi”. It works in the whole terminal.",
    href: "/at-the-airport/services-amenities",
  },
  {
    icon: "assistance",
    title: "Special assistance",
    text: "Tell your airline at least 48 hours before you fly.",
    href: "/corporate/accessibility",
  },
  {
    icon: "baggage",
    title: "Baggage",
    text: "Your airline sets the size and weight. There is no luggage storage.",
    href: "/travel/baggage-policies",
  },
  {
    icon: "passport",
    title: "Passport and visas",
    text: "Six months left on your passport, and a ticket home or onward.",
    href: "/travel/visa-immigration-guidelines",
  },
  {
    icon: "customs",
    title: "What you can bring in",
    text: "One litre of wine or spirits and 200 cigarettes from age 18, other goods up to EC$1,000. Not after a trip of under 24 hours.",
    href: "/travel/customs-duty-free-regulations",
  },
  {
    icon: "family",
    title: "Family washrooms",
    text: "Throughout the terminal, for small children and for wheelchairs.",
    href: "/corporate/accessibility",
  },
  {
    icon: "pets",
    title: "Pets",
    text: "In a carrier inside the terminal. There is a relief area outside.",
    href: "/travel/flying-with-pets",
  },
  {
    icon: "lost",
    title: "Lost something?",
    text: "Lost and Found is in the Security Department.",
    href: "/travel/lost-and-found",
  },
];

/** Each links to the page of the Grenada Tourism Authority that it was checked on. */
export const PLACES_TO_SEE = [
  {
    title: "Grand Anse Beach",
    text: "Two miles of white sand",
    image: "/images/places/grand-anse.svg",
    field: "bg-[#0a5f80]",
    href: "https://www.puregrenada.com/grand-anse-beach/",
  },
  {
    title: "Underwater Sculpture Park",
    text: "Snorkel among statues at Molinière",
    image: "/images/places/sculpture-park.svg",
    field: "bg-[#063f5c]",
    href: "https://www.puregrenada.com/underwatersculpturepark/",
  },
  {
    title: "Grand Etang",
    text: "Forest park around a crater lake",
    image: "/images/places/grand-etang.svg",
    field: "bg-[#00583a]",
    href: "https://www.puregrenada.com/grand-etang-national-park-forest-reserve/",
  },
  {
    title: "Gouyave Nutmeg Station",
    text: "See how the island’s spice is made ready",
    image: "/images/places/gouyave-nutmeg.svg",
    field: "bg-[#b3261e]",
    href: "https://www.puregrenada.com/gouyave-nutmeg-processing-station/",
  },
] as const;

export interface GrenadaDate {
  /** The first day that it is over, in Grenada. */
  endsBefore: string;
  href?: string;
  text: string;
  title: string;
  when: string;
}

/**
 * Holidays: Bank Holidays Act, Cap. 25 (a holiday on a Sunday moves to the Monday).
 * Spicemas: dates of the Spicemas Corporation's own calendar, read on 29 December 2026.
 */
export const GRENADA_DATES: readonly GrenadaDate[] = [
  {
    when: "7 Feb 2027",
    title: "Independence Day",
    text: "A Sunday, so Monday 8 February is the public holiday",
    endsBefore: "2027-02-09",
  },
  {
    when: "9 and 10 Aug 2027",
    title: "Spicemas, Grenada’s carnival",
    text: "J’ouvert, Monday Night Mas and Fancy Mas",
    href: "https://spicemasgrenada.com/",
    endsBefore: "2027-08-11",
  },
  {
    when: "25 Oct 2027",
    title: "Thanksgiving",
    text: "Public holiday",
    endsBefore: "2027-10-26",
  },
];

/** Grenada is four hours behind UTC all year. */
const GRENADA_OFFSET = "T00:00:00-04:00";

/** The dates that are not over yet. The site is static, so this runs at each build. */
export function datesFrom(now: Date): GrenadaDate[] {
  return GRENADA_DATES.filter(
    ({ endsBefore }) => new Date(`${endsBefore}${GRENADA_OFFSET}`) > now
  );
}

export const WEATHER_URL = "https://weather.barrels.gd";
