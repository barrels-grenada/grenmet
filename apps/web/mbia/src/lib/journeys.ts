/** The two journeys through the terminal, step by step, on the home page. */

export interface JourneyStep {
  link?: { href: string; label: string };
  /** One word or time, set very large. */
  sign: string;
  text: string;
  title: string;
}

export type Journey = "arrivals" | "departures";

/**
 * Taken from content/travel/ (check-in procedures, travel tips, baggage, visa
 * and customs pages). When one of those pages changes, change it here too.
 */
export const JOURNEYS: Record<
  Journey,
  { label: string; steps: JourneyStep[]; title: string }
> = {
  departures: {
    label: "Departures",
    title: "Follow the line to your plane",
    steps: [
      {
        sign: "24 hrs",
        title: "Check in online",
        text: "Most of our airlines open online check-in up to 24 hours before departure.",
        link: {
          href: "/travel/check-in-procedures",
          label: "How check-in works",
        },
      },
      {
        sign: "3 hrs",
        title: "Be at the airport",
        text: "For an international flight. For a domestic flight, come 2 hours before.",
      },
      {
        sign: "1 hr",
        title: "Check-in closes",
        text: "Some airlines close earlier, so ask yours.",
      },
      {
        sign: "Security",
        title: "Finish your drink first",
        text: "Drinks can’t go through. Food can, but an officer may ask you to open it.",
        link: {
          href: "/travel/travel-tips-faqs",
          label: "What you can take",
        },
      },
      {
        sign: "Gate",
        title: "Sit back",
        text: "Restaurants and duty-free shops are on this side too.",
      },
    ],
  },
  arrivals: {
    label: "Arrivals",
    title: "Follow the line to the door",
    steps: [
      {
        sign: "On board",
        title: "Fill in your form",
        text: "Your airline gives you the immigration and customs form. There are more in the Arrivals Hall.",
      },
      {
        sign: "Passport",
        title: "Have two things ready",
        text: "A passport that is valid for at least six months after you arrive, and a valid ticket back home or onward.",
        link: {
          href: "/travel/visa-immigration-guidelines",
          label: "Do I need a visa?",
        },
      },
      {
        sign: "Bags",
        title: "Take your luggage",
        text: "Red Caps can carry it for you. If a bag is missing, tell your airline.",
      },
      {
        sign: "Customs",
        title: "Green or red",
        text: "Nothing to declare? Take the green channel. Otherwise take the red one.",
        link: {
          href: "/travel/customs-duty-free-regulations",
          label: "What you can bring",
        },
      },
      {
        sign: "Outside",
        title: "Welcome to Grenada",
        text: "Car rental companies are at the airport. Drivers can stop at the door only to load and unload.",
        link: {
          href: "/travel/ground-transportation",
          label: "Rent a car",
        },
      },
    ],
  },
};

/** The journey that the address asks for; departures when it asks for none. */
export function journeyFromHash(hash: string): Journey {
  return hash === "#arrivals" ? "arrivals" : "departures";
}
