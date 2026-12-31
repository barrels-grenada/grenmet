import { AIRPORT_SITE_URL } from "@/lib/site";

/**
 * The words of the first page that have no page of their own on this site. The
 * business facts, fees and rules come from the airport website (apps/web/mbia/content);
 * `home.test.ts` fails when one of them changes there.
 */

const onAirportSite = (path: string) => `${AIRPORT_SITE_URL}${path}`;

export type BusinessIcon = "cargo" | "meeting" | "private" | "supply";

export interface BusinessOffer {
  /** The colour of a tile without a photo. */
  field?: string;
  href: string;
  icon?: BusinessIcon;
  photo?: { alt: string; focus: string; src: string; wide?: boolean };
  /** A price in its own circle on the photo. */
  price?: string;
  text: string;
  title: string;
}

export const BUSINESS: readonly BusinessOffer[] = [
  {
    title: "Fly a new route here",
    text: "Scheduled, seasonal or charter flights from places without a direct service.",
    href: onAirportSite("/business/air-service-development"),
    photo: {
      // A crop of mbia-aerial.webp, the airport's own photo.
      src: "/images/apron.webp",
      alt: "Aircraft on the apron beside the terminal",
      focus: "50% 40%",
      wide: true,
    },
    field: "bg-gaa-sky text-gaa-ink",
  },
  {
    title: "Move cargo",
    text: "Amerijet, DHL, Virgin Atlantic Cargo, ASG Cargo and American Airlines Cargo work here.",
    href: onAirportSite("/business/air-cargo-services"),
    icon: "cargo",
    field: "bg-gaa-gold text-gaa-navy-ink",
  },
  {
    title: "Supply aviation services",
    text: "Fuel, ground handling, catering, aircraft security and maintenance.",
    href: onAirportSite("/business/aviation-support-services"),
    icon: "supply",
    field: "bg-gaa-coral text-gaa-navy-ink",
  },
  {
    title: "Advertise",
    text: "Indoor, outdoor, or your own pop-up booth in the terminal.",
    href: onAirportSite("/business/advertising-promotions"),
    photo: {
      src: "/images/traveller.webp",
      alt: "A traveller walks past lit posters in the baggage hall",
      focus: "50% 27%",
    },
    field: "bg-gaa-navy-ink text-white",
  },
  {
    title: "Rent a shop or an office",
    text: "Commercial and office space, with a published schedule of fees.",
    href: onAirportSite("/business/non-aeronautical-fee"),
    photo: {
      src: "/images/shopping.webp",
      alt: "Shops in the departure hall",
      focus: "50% 50%",
    },
    field: "bg-gaa-sky text-gaa-ink",
  },
  {
    title: "Hold a meeting",
    text: "A conference room, EC$345 a day. Also a training room, the art gallery and the grounds.",
    href: onAirportSite("/business/meeting-events-spaces"),
    icon: "meeting",
    field: "bg-gaa-blue text-white",
  },
  {
    title: "Handle a private flight",
    text: "Aviation Services of Grenada and IAM Jet Centre serve you on the ground.",
    href: onAirportSite("/business/aviation-support-services"),
    icon: "private",
    field: "bg-gaa-sky text-gaa-ink",
  },
  {
    title: "Film or photograph",
    text: "Apply at least 10 days before.",
    href: onAirportSite("/corporate/filming-photography"),
    photo: {
      src: "/images/wayfinding-sign.webp",
      alt: "The green sign for departures and arrivals",
      focus: "50% 40%",
      wide: true,
    },
    price: "EC$950",
    field: "bg-gaa-navy-ink text-white",
  },
];

/** Photos of a place today, not of the year beside them. */
export const HISTORY = [
  {
    year: "1943",
    text: "Pearls opens, Grenada’s first airport",
    image: "/images/pearls.webp",
    focus: "70% 50%",
  },
  {
    year: "1968",
    text: "Carriacou’s airport opens",
    image: "/images/herbert-a-blaize.webp",
    focus: "30% 60%",
  },
  {
    year: "1984",
    text: "Point Salines replaces Pearls",
    image: "/images/mbia-terminal-sea.webp",
    focus: "60% 50%",
  },
  {
    year: "2009",
    text: "Point Salines takes the name of Maurice Bishop",
    image: "/images/wayfinding-sign.webp",
    focus: "50% 30%",
  },
  {
    year: "2025",
    text: "The runway and terminal upgrade is handed over",
    image: "/images/mbia-aerial.webp",
    focus: "45% 70%",
  },
  {
    year: "2026",
    text: "Carriacou’s airport takes the name of Herbert A. Blaize",
    image: "/images/herbert-a-blaize.webp",
    focus: "85% 60%",
  },
] as const;

/** Shortened from "Community" on the About page (content/pages/about.mdx). */
export const COMMUNITY = [
  {
    title: "Walk the Runway",
    text: "A fitness challenge, in 2024 and 2025",
    field: "bg-gaa-sky text-gaa-ink",
  },
  {
    title: "Health Fair",
    text: "For the airport community, in 2023 and 2025",
    field: "bg-gaa-navy-ink text-white",
  },
  {
    title: "Career Day",
    text: "Students meet aviation, in 2023 and 2024",
    field: "bg-gaa-coral text-gaa-navy-ink",
  },
  {
    title: "Our Artists Take Flight",
    text: "Work by local artists in the airport",
    field: "bg-gaa-sky text-gaa-ink",
  },
  {
    title: "School tours",
    text: "Educational visits for students",
    field: "bg-gaa-blue text-white",
  },
  {
    title: "Donation boxes",
    text: "Every currency helps local charities",
    field: "bg-gaa-gold text-gaa-navy-ink",
  },
] as const;

export const FEES_AND_RULES = [
  {
    title: "Aeronautical fees and charges",
    text: "Updated in December 2023",
    href: onAirportSite("/business/aeronautical-fee"),
    kind: "Fees",
  },
  {
    title: "Fees for space and airport services",
    text: "Shops, offices and services at the airport",
    href: onAirportSite("/business/non-aeronautical-fee"),
    kind: "Fees",
  },
  {
    title: "Flying a drone",
    text: "Not within 5 km of the airport without permission",
    href: onAirportSite("/corporate/drone-policy"),
    kind: "Rule",
  },
  {
    title: "Filming and photography",
    text: "Permission first",
    href: onAirportSite("/corporate/filming-photography"),
    kind: "Rule",
  },
] as const;
