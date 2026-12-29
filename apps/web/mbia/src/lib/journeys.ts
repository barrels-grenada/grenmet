/** The two journeys through the terminal, step by step, on the home page. */

export interface JourneyStep {
  link?: { href: string; label: string };
  /** One word or time, at the start of its line. */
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
        text: "Most of our airlines open it 24 hours before departure.",
        link: {
          href: "/travel/check-in-procedures",
          label: "How check-in works",
        },
      },
      {
        sign: "3 hrs",
        title: "Be at the airport",
        text: "2 hours for a domestic flight.",
      },
      {
        sign: "1 hr",
        title: "Check-in closes",
        text: "Some airlines close earlier.",
      },
      {
        sign: "Security",
        title: "Finish your drink first",
        text: "Drinks can’t go through, food can.",
        link: {
          href: "/travel/travel-tips-faqs",
          label: "What you can take",
        },
      },
      {
        sign: "Gate",
        title: "Sit back",
        text: "Food and duty-free are here too.",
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
        text: "Your airline gives it to you. There are more in the Arrivals Hall.",
      },
      {
        sign: "Passport",
        title: "Valid for six months",
        text: "From the day you arrive. Have your ticket home or onward ready too.",
        link: {
          href: "/travel/visa-immigration-guidelines",
          label: "Do I need a visa?",
        },
      },
      {
        sign: "Bags",
        title: "Take your luggage",
        text: "Is a bag missing? Tell your airline.",
      },
      {
        sign: "Customs",
        title: "Green or red",
        text: "Red if you have goods to declare, or are not sure.",
        link: {
          href: "/travel/customs-duty-free-regulations",
          label: "What you can bring",
        },
      },
      {
        sign: "Outside",
        title: "Welcome to Grenada",
        text: "Taxis and car rental are just outside the Arrivals Hall.",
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
