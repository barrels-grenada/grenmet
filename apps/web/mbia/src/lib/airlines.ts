export interface Airline {
  href: string;
  name: string;
  /** The airline's own page for flight status, when it has an address of its own. */
  status?: string;
}

/**
 * The same airlines and addresses as content/travel/airlines-serving.mdx. Every
 * page was opened on 28 December 2026 and is the airline's own.
 */
export const AIRLINES: readonly Airline[] = [
  { name: "American Airlines", href: "https://www.aa.com" },
  { name: "JetBlue", href: "https://www.jetblue.com" },
  { name: "Virgin Atlantic", href: "https://www.virginatlantic.com" },
  {
    name: "British Airways",
    href: "https://www.britishairways.com",
    status:
      "https://www.britishairways.com/travel/flightstatus/public/en_gb/search",
  },
  { name: "Air Canada", href: "https://www.aircanada.com" },
  {
    name: "WestJet",
    href: "https://www.westjet.com",
    status: "https://www.westjet.com/en-us/flights/status",
  },
  { name: "Caribbean Airlines", href: "https://www.caribbean-airlines.com" },
  {
    name: "interCaribbean Airways",
    href: "https://www.intercaribbean.com/",
    status: "https://www.intercaribbean.com/travel-tools/flight-track.html",
  },
  { name: "Sunrise Airways", href: "https://www.sunriseairways.net" },
  { name: "SVG Air", href: "https://flysvgair.com/" },
  {
    name: "LIAT Air",
    href: "https://flights.flyliatair.com/en/flights-from-grenada",
  },
];

/** Where a traveller asks about a flight: the status page, else the website. */
export const flightStatusPage = ({ href, status }: Airline) => status ?? href;
