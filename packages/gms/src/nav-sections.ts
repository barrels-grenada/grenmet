export interface NavLink {
  /**
   * Built, but the product it describes is not issued yet. The page keeps its
   * structure and its placeholder notice; the menu shows a small "Coming"
   * label. Unlike `planned`, it routes to the real page, so nothing shadows it.
   */
  coming?: boolean;
  /** One line, shown under the name in the sitemap and section pages. */
  description: string;
  href: string;
  name: string;
  /**
   * Not built yet. The planned-page route serves it as a "not yet available"
   * placeholder so the menu can show the full IA; see `plannedPage`.
   */
  planned?: boolean;
}

export interface NavGroup {
  heading: string;
  links: NavLink[];
}

/** Live card shown beside a section's links in the desktop menu. */
export type NavFeature =
  | { kind: "alerts" }
  | { kind: "forecast" }
  | {
      kind: "link";
      /** Short uppercase kicker, e.g. "For pilots". */
      eyebrow: string;
      href: string;
      cta: string;
      text: string;
    };

export interface NavSection {
  /** One sentence under the section name in the menu and on its index page. */
  blurb: string;
  featured: NavFeature;
  groups: NavGroup[];
  /** The section's URL root and index page. */
  href: string;
  label: string;
}

const link = (name: string, href: string, description: string): NavLink => ({
  name,
  href,
  description,
});

const planned = (name: string, href: string, description: string): NavLink => ({
  name,
  href,
  description,
  planned: true,
});

const coming = (name: string, href: string, description: string): NavLink => ({
  name,
  href,
  description,
  coming: true,
});

/**
 * Primary site navigation — seven sections, one URL root each (Bold sky IA,
 * 28 Sep 2026). Shared by the mobile drawer, the desktop mega menu, the
 * sitemap, breadcrumbs and section index pages so every surface stays in sync.
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    label: "Alerts",
    href: "/alerts",
    blurb:
      "Official alerts, warnings and bulletins for Grenada, Carriacou and Petite Martinique.",
    featured: { kind: "alerts" },
    groups: [
      {
        heading: "In effect",
        links: [
          link(
            "Alerts in effect",
            "/alerts",
            "Warnings in effect now, by level and hazard"
          ),
          link(
            "Plan your week",
            "/plan-your-week",
            "What this week's alerts mean for each sector"
          ),
          link(
            "Past alerts",
            "/alerts/past",
            "Warnings that ended in the last 30 days"
          ),
        ],
      },
      {
        heading: "By hazard",
        links: [
          link(
            "Tropical cyclone",
            "/alerts/cyclone",
            "Storm tracks, watches and warnings"
          ),
          link(
            "Flood & heavy rain",
            "/alerts/bulletins/flood",
            "Flood and heavy rain bulletins"
          ),
          link(
            "Thunderstorm",
            "/alerts/bulletins/thunderstorm",
            "Thunderstorm bulletins"
          ),
          link("Wind", "/alerts/bulletins/wind", "Strong wind bulletins"),
          link("Heat", "/alerts/bulletins/heat", "Heat bulletins"),
          link(
            "Marine",
            "/alerts/bulletins/marine",
            "Small craft alerts and rough seas"
          ),
          link(
            "Coastal",
            "/alerts/bulletins/coastal",
            "High surf, swell and coastal flooding"
          ),
          link(
            "Saharan dust",
            "/alerts/bulletins/dust",
            "Dust and haze bulletins"
          ),
          link(
            "Tsunami",
            "/alerts/tsunami",
            "Threat levels, natural signs and what to do"
          ),
          link(
            "Earthquakes & natural events",
            "/alerts/natural-hazards",
            "Earthquakes, volcanoes and space weather from USGS, NASA and NOAA"
          ),
        ],
      },
      {
        heading: "GMS alerts",
        links: [
          link(
            "All GMS alerts",
            "/alerts/bulletins",
            "Green-level alerts issued by GMS for nine hazards"
          ),
        ],
      },
      {
        heading: "How alerts work",
        links: [
          link(
            "Warning levels",
            "/alerts/levels",
            "How the green-to-red scale works"
          ),
          link(
            "Impact-based warnings",
            "/alerts/impact",
            "What a warning means for you"
          ),
          link(
            "Reading a warning",
            "/alerts/understanding",
            "How to read a warning and act on it"
          ),
          link(
            "Exercises & drills",
            "/alerts/exercise",
            "How test alerts are marked"
          ),
        ],
      },
      {
        heading: "Prepare",
        links: [
          link(
            "Hurricane",
            "/alerts/prepare/hurricane",
            "What every household should have ready"
          ),
          link(
            "Flood",
            "/alerts/prepare/flood",
            "Before, during and after heavy rain"
          ),
          link(
            "Lightning",
            "/alerts/prepare/lightning",
            "Staying safe when thunder roars"
          ),
          link(
            "Heat",
            "/alerts/prepare/heat",
            "Keeping cool on the hottest days"
          ),
          link(
            "Tsunami",
            "/alerts/prepare/tsunami",
            "Know the signs and where to go"
          ),
        ],
      },
      {
        heading: "Get alerts",
        links: [
          link(
            "All alert channels",
            "/alerts/get-alerts",
            "Every channel alerts reach you through"
          ),
          coming(
            "GMS app",
            "/app-guide",
            "Warnings and forecasts on your phone"
          ),
          link(
            "CAP feeds",
            "/alerts/get-alerts/cap",
            "Machine-readable alerts (the Common Alerting Protocol) for apps and agencies"
          ),
        ],
      },
    ],
  },
  {
    label: "Weather",
    href: "/weather",
    blurb: "Forecasts, what is happening now, maps and observations.",
    featured: { kind: "forecast" },
    groups: [
      {
        heading: "Forecasts",
        links: [
          link(
            "Today",
            "/weather",
            "Conditions, tides and sun times for today"
          ),
          link(
            "Next 5 days",
            "/weather/5-day",
            "Tonight and the next four days"
          ),
          link(
            "Weather synopsis",
            "/weather/synopsis",
            "The forecaster's plain-language summary"
          ),
          coming(
            "Nowcast",
            "/weather/nowcast",
            "Rain and wind over the next six hours"
          ),
          link(
            "Issued forecasts",
            "/weather/issued",
            "Every forecast and marine forecast GMS has issued"
          ),
          coming(
            "Product archive",
            "/weather/archive",
            "Past forecasts, warnings and bulletins"
          ),
          link(
            "Tropical Weather Outlook",
            "/weather/tropics",
            "Systems that could affect us in the next seven days"
          ),
        ],
      },
      {
        heading: "Right now",
        links: [
          link(
            "Current conditions",
            "/weather/conditions",
            "The latest observations from Point Salines"
          ),
          coming("Radar", "/weather/radar", "Rainfall over Grenada right now"),
          link(
            "Satellite",
            "/weather/satellite",
            "Cloud and storms across the region"
          ),
          coming(
            "Lightning",
            "/weather/lightning",
            "Recent lightning strikes around the islands"
          ),
          coming(
            "Rainfall",
            "/weather/rainfall",
            "Rain totals from the last 24 hours"
          ),
          planned(
            "Audio forecast",
            "/weather/audio",
            "Listen to the latest forecast"
          ),
          planned(
            "Video forecast",
            "/weather/video",
            "Watch the latest weather briefing"
          ),
        ],
      },
      {
        heading: "Tropical weather",
        links: [
          link(
            "Tropical waves",
            "/weather/tropics/waves",
            "Waves crossing the Atlantic towards us"
          ),
          link(
            "Hurricane season",
            "/weather/tropics/season",
            "This season so far, and what to expect"
          ),
        ],
      },
      {
        heading: "Atmosphere",
        links: [
          coming(
            "Saharan dust",
            "/weather/dust",
            "Five-day dust outlook and visibility"
          ),
          coming("UV index", "/weather/uv", "How strong the sun is today"),
          coming(
            "Heat index",
            "/weather/heat",
            "How hot it feels, and when to take care"
          ),
        ],
      },
      {
        heading: "Maps & models",
        links: [
          planned(
            "Interactive map",
            "/weather/map",
            "Satellite, radar, rain and wind on one map"
          ),
          coming(
            "Model guidance",
            "/weather/models",
            "The numerical guidance behind the forecast"
          ),
          coming(
            "Surface analysis",
            "/weather/analyses",
            "The features driving today's weather"
          ),
        ],
      },
      {
        heading: "Observations",
        links: [
          link(
            "All observations",
            "/weather/observations",
            "Latest readings from across the network"
          ),
          coming(
            "Stations",
            "/weather/observations/stations",
            "Every station, what it measures and where"
          ),
          coming(
            "Weather cameras",
            "/weather/observations/cameras",
            "Live views of sky and sea"
          ),
          coming(
            "Water levels",
            "/weather/observations/water-levels",
            "River and coastal water level sensors"
          ),
          coming(
            "Upper air",
            "/weather/observations/upper-air",
            "Soundings through the atmosphere"
          ),
          coming(
            "School stations",
            "/weather/observations/school-stations",
            "Student-run stations in the network"
          ),
        ],
      },
      {
        heading: "Sun & sky",
        links: [
          link(
            "Sunrise, sunset and moon",
            "/weather/sun-and-sky",
            "Sun times and day length for seven days"
          ),
          link(
            "Night sky",
            "/weather/sun-and-sky/night-sky",
            "What to look for after dark this month"
          ),
        ],
      },
    ],
  },
  {
    label: "Marine",
    href: "/marine",
    blurb: "Sea state, beaches, fishing, ocean and marine safety.",
    featured: {
      kind: "link",
      eyebrow: "Going on the water?",
      text: "Wind, sea state and swell for Grenada waters.",
      cta: "Marine forecast",
      href: "/marine/forecast",
    },
    groups: [
      {
        heading: "Forecasts",
        links: [
          link(
            "Marine forecast",
            "/marine/forecast",
            "Wind, sea state and swell for Grenada waters"
          ),
          coming(
            "Coastal waters",
            "/marine/coastal",
            "Conditions by zone within 12 nautical miles"
          ),
          coming(
            "Sea conditions",
            "/marine/sea-conditions",
            "Observed sea state around the islands"
          ),
          coming(
            "Waves & swell",
            "/marine/wave-swell",
            "Significant height, period and direction"
          ),
          link("Tides", "/marine/tides", "Predicted high and low water"),
          coming(
            "Nearshore wave model",
            "/marine/wave-model",
            "High-resolution wave modelling"
          ),
          link(
            "Small craft alerts and warnings",
            "/marine/small-craft",
            "Marine alerts and warnings for small vessels"
          ),
        ],
      },
      {
        heading: "Beaches",
        links: [
          coming(
            "Beach conditions",
            "/marine/beaches",
            "Surf, UV and water quality at popular beaches"
          ),
        ],
      },
      {
        heading: "Fishing",
        links: [
          link(
            "Fisher's forecast",
            "/marine/fishing",
            "Sea, wind and weather for a day's fishing"
          ),
        ],
      },
      {
        heading: "Ocean",
        links: [
          coming(
            "Sea temperature",
            "/marine/ocean/sea-temperature",
            "How warm the water is, and against normal"
          ),
          coming(
            "Coral heat stress",
            "/marine/ocean/coral",
            "Bleaching risk for Grenada's reefs"
          ),
        ],
      },
      {
        heading: "Sargassum",
        links: [
          coming(
            "Sargassum outlook",
            "/marine/sargassum",
            "Where seaweed may reach the coast"
          ),
        ],
      },
      {
        heading: "Safety",
        links: [
          link("Marine safety", "/marine/safety", "Staying safe on the water"),
          link(
            "Rip currents",
            "/marine/safety/rip-currents",
            "Spotting and escaping a rip"
          ),
        ],
      },
    ],
  },
  {
    label: "Climate",
    href: "/climate",
    blurb: "Grenada's climate now, outlooks, data and records.",
    featured: {
      kind: "link",
      eyebrow: "Last month",
      text: "How last month's rain and temperature compared with normal.",
      cta: "Climate Bulletin",
      href: "/climate/monthly",
    },
    groups: [
      {
        heading: "Climate now",
        links: [
          link(
            "Climate Bulletin",
            "/climate/monthly",
            "How last month compared with normal"
          ),
          coming(
            "Drought status",
            "/climate/drought",
            "Dry-spell status across the tri-island state"
          ),
          coming(
            "Climate dashboard",
            "/climate/dashboard",
            "Rain, temperature and sea at a glance"
          ),
        ],
      },
      {
        heading: "Outlooks",
        links: [
          coming(
            "Seasonal outlook",
            "/climate/seasonal",
            "Rainfall and temperature for the months ahead"
          ),
          link(
            "El Niño & La Niña",
            "/climate/enso",
            "How the Pacific shapes our seasons"
          ),
        ],
      },
      {
        heading: "Grenada's climate",
        links: [
          coming(
            "Climate normals",
            "/climate/normals",
            "What a typical month looks like"
          ),
          link(
            "Weather by month",
            "/climate/by-month",
            "What to expect each month of the year"
          ),
        ],
      },
      {
        heading: "Climate data",
        links: [
          coming("Rainfall", "/climate/rainfall", "Monthly and daily totals"),
          coming(
            "Temperature",
            "/climate/temperature",
            "Highs, lows and averages"
          ),
          coming(
            "Historical data",
            "/climate/historical",
            "Past observations through the record"
          ),
          coming(
            "Records",
            "/climate/records",
            "Hottest, wettest and windiest on record"
          ),
        ],
      },
      {
        heading: "Climate change",
        links: [
          link(
            "Grenada trends",
            "/climate/change",
            "How our climate is changing"
          ),
          link(
            "Sea level",
            "/climate/change/sea-level",
            "Rising seas around the islands"
          ),
        ],
      },
      {
        heading: "Reports",
        links: [
          coming(
            "Publications",
            "/climate/publications",
            "Reports, bulletins and studies"
          ),
          coming(
            "GMS Weather Brief",
            "/climate/newsletter",
            "Daily alerts, forecast and posts by email"
          ),
          link(
            "Request data",
            "/climate/data-request",
            "Climate data for research or business"
          ),
        ],
      },
    ],
  },
  {
    label: "Services",
    href: "/services",
    blurb: "Specialist weather services for sectors and partners.",
    featured: {
      kind: "link",
      eyebrow: "For pilots",
      text: "Observations, terminal forecasts and briefings for TGPY and TGPZ.",
      cta: "Aviation weather",
      href: "/services/aviation",
    },
    groups: [
      {
        heading: "Aviation",
        links: [
          link(
            "Aviation weather",
            "/services/aviation",
            "Aerodromes, products and briefings"
          ),
          coming(
            "METAR and TAF",
            "/services/aviation/metar-taf",
            "Current observations and terminal forecasts"
          ),
          coming(
            "Flight winds",
            "/services/aviation/flight-winds",
            "Wind and temperature at flight levels"
          ),
          coming(
            "Significant weather",
            "/services/aviation/sigwx",
            "Regional significant weather"
          ),
          link(
            "Pre-flight briefing",
            "/services/aviation/briefing",
            "The briefing service for operators"
          ),
        ],
      },
      {
        heading: "Agriculture",
        links: [
          coming(
            "Agriculture weather",
            "/services/agriculture",
            "Rainfall and dry-spell outlooks for growers"
          ),
        ],
      },
      {
        heading: "Tourism & events",
        links: [
          coming(
            "Visitor weather",
            "/services/tourism",
            "Planning weather for visitors"
          ),
          coming(
            "Event forecasts",
            "/services/tourism/events",
            "Venue forecasts for Grenada's calendar"
          ),
        ],
      },
      {
        heading: "Health",
        links: [
          coming(
            "Health weather",
            "/services/health",
            "Heat, dust and air-quality guidance"
          ),
        ],
      },
      {
        heading: "Roads & transport",
        links: [
          planned(
            "Roads & transport",
            "/services/roads-transport",
            "Flooding, landslides and travel after heavy rain"
          ),
        ],
      },
      {
        heading: "Data",
        links: [
          link(
            "Data & API",
            "/services/data",
            "Machine-readable forecasts and observations"
          ),
        ],
      },
    ],
  },
  {
    label: "Learn & Explore",
    href: "/explore",
    blurb:
      "Stories and explainers about Grenada's weather, ocean, climate and sky.",
    featured: {
      kind: "link",
      eyebrow: "Explained by GMS",
      text: "Plain-language answers to questions about Grenada's weather.",
      cta: "Read the explainers",
      href: "/explore/explained",
    },
    groups: [
      {
        heading: "Earth & Weather",
        links: [
          link(
            "Latest news",
            "/explore/news",
            "Stories from the forecast desk"
          ),
          link(
            "From the Desk",
            "/explore/updates",
            "The forecast desk on what we issue"
          ),
          link(
            "Latest reports",
            "/explore/reports",
            "Our reports and bulletins, explained"
          ),
        ],
      },
      {
        heading: "Explained by GMS",
        links: [
          link(
            "All explainers",
            "/explore/explained",
            "Grenada's weather and climate, explained"
          ),
          link(
            "Ask a meteorologist",
            "/explore/ask",
            "Send us a question about the weather"
          ),
        ],
      },
      {
        heading: "Weather history",
        links: [
          link(
            "Historic hurricanes",
            "/explore/history/hurricanes",
            "Janet, Ivan, Emily, Beryl and more"
          ),
          link(
            "Hurricane names",
            "/explore/hurricane-names",
            "How storms are named and names retired"
          ),
        ],
      },
      {
        heading: "Behind the forecast",
        links: [
          link(
            "How forecasts are made",
            "/explore/how-forecasts-are-made",
            "From observation to bulletin"
          ),
        ],
      },
      {
        heading: "Schools & kids",
        links: [
          link(
            "School resources",
            "/explore/school",
            "Lesson material about Grenada's weather"
          ),
        ],
      },
      {
        heading: "Interactive",
        links: [
          link(
            "Weather quiz",
            "/explore/quiz",
            "Test what you know about the weather"
          ),
          link("Glossary", "/explore/glossary", "The terms we use"),
          link("FAQs", "/explore/faqs", "Common questions about our services"),
          coming(
            "Downloads",
            "/explore/downloads",
            "Forms, posters and guides to keep"
          ),
        ],
      },
    ],
  },
  {
    label: "About",
    href: "/about",
    blurb:
      "The Grenada Meteorological Service, its people, network and partners.",
    featured: {
      kind: "link",
      eyebrow: "Forecast office",
      text: "Open 24 hours at Maurice Bishop International Airport.",
      cta: "Contact GMS",
      href: "/about/contact",
    },
    groups: [
      {
        heading: "About GMS",
        links: [
          link("What we do", "/about", "Who we are and what we do"),
          coming(
            "Our history",
            "/about/history",
            "How meteorology in Grenada developed"
          ),
          link("Careers", "/about/careers", "Working at GMS"),
          link(
            "Contact",
            "/about/contact",
            "Enquiries, media and data requests"
          ),
        ],
      },
      {
        heading: "Observing network",
        links: [
          coming(
            "Observing network",
            "/about/network",
            "Where our observations come from"
          ),
        ],
      },
      {
        heading: "Public services",
        links: [
          link(
            "Disaster management",
            "/about/disaster-management",
            "Hazard briefings for planners and responders"
          ),
          coming(
            "Construction",
            "/about/construction",
            "Wind and rain windows for site planning"
          ),
          link(
            "Education",
            "/about/education",
            "Weather resources for schools"
          ),
          coming(
            "Media",
            "/about/media",
            "Broadcast-ready data, graphics and interviews"
          ),
        ],
      },
      {
        heading: "Standards & partners",
        links: [
          link(
            "Standards and partners",
            "/about/standards",
            "WMO, ICAO and regional cooperation"
          ),
          link(
            "Regional weather",
            "/about/regional",
            "Neighbouring services and regional centres"
          ),
        ],
      },
      {
        heading: "Performance",
        links: [
          coming(
            "Forecast accuracy",
            "/about/performance",
            "How well our forecasts verify"
          ),
        ],
      },
      {
        heading: "Help",
        links: [
          link("Website help", "/help", "How to read this site"),
          link("Accessibility", "/accessibility", "Using this site your way"),
        ],
      },
    ],
  },
];

/**
 * Site-wide pages linked from the footer rather than the menu. They belong to
 * the About section (`FOOTER_GROUP_SECTION`) for breadcrumbs and the sitemap,
 * so the trail reads About › About this site › Privacy.
 */
export const FOOTER_GROUP: NavGroup = {
  heading: "About this site",
  links: [
    link(
      "Privacy",
      "/privacy",
      "How we handle your data and the controls on this site"
    ),
    link("Sitemap", "/sitemap", "Every page on the site, by section"),
    link(
      "Disclaimer",
      "/disclaimer",
      "What the information on this site is for"
    ),
  ],
};

/** The section the footer group's pages sit under. */
export const FOOTER_GROUP_SECTION = "/about";

/** Every link in a section, in order — what the mobile drawer lists. */
export function sectionLinks(section: NavSection): NavLink[] {
  return section.groups.flatMap((group) => group.links);
}

/** Whether a menu entry carries the "Coming" label (not issued or not built yet). */
export function isComing(link: NavLink): boolean {
  return Boolean(link.planned || link.coming);
}

/**
 * The sections the public menus (desktop mega menu, mobile drawer) render:
 * every Coming or planned link is hidden, and a group or section left empty
 * goes with them. The pages and routes stay; the sitemap, breadcrumbs, search
 * and CMS link picker keep reading the full `NAV_SECTIONS`.
 */
export function visibleNavSections(
  sections: readonly NavSection[]
): NavSection[] {
  return sections.flatMap((section) => {
    const groups = section.groups.flatMap((group) => {
      const links = group.links.filter((link) => !isComing(link));
      return links.length > 0 ? [{ ...group, links }] : [];
    });
    return groups.length > 0 ? [{ ...section, groups }] : [];
  });
}

export const PUBLIC_NAV_SECTIONS: NavSection[] =
  visibleNavSections(NAV_SECTIONS);

/** Every planned (not yet built) link, keyed by path, with its section. */
export function plannedPage(
  path: string
): { link: NavLink; section: NavSection } | undefined {
  for (const section of NAV_SECTIONS) {
    const found = sectionLinks(section).find(
      (entry) => entry.planned && entry.href === path
    );
    if (found) {
      return { link: found, section };
    }
  }
  return undefined;
}

/** Paths the planned-page route renders. */
export function plannedPaths(): string[] {
  return NAV_SECTIONS.flatMap((section) =>
    sectionLinks(section)
      .filter((entry) => entry.planned)
      .map((entry) => entry.href)
  );
}

const NON_SLUG_CHARS = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-|-$/gu;

const toSlug = (text: string) =>
  text.toLowerCase().replace(NON_SLUG_CHARS, "-").replace(EDGE_DASHES, "");

/** Stable anchor for a section on the sitemap page, e.g. "Weather" → "weather". */
export function sectionId(label: string): string {
  return toSlug(label);
}

/** Stable sitemap anchor for a group, e.g. About / "About GMS" → "about--about-gms". */
export function groupId(sectionLabel: string, heading: string): string {
  return `${toSlug(sectionLabel)}--${toSlug(heading)}`;
}
