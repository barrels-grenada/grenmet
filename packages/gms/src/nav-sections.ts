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
  /** What an unfinished page will hold, for the team; the site does not show it. */
  later?: string;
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
  /** What is inside, in a few words: one line under the name in the phone menu. */
  brief: string;
  featured: NavFeature;
  groups: NavGroup[];
  /** The section's URL root and index page. */
  href: string;
  label: string;
}

/*
 * The helper name is the page's status, and its only record: the menus, the
 * footer and the section pages all read it. They take the
 * same arguments, so a finished page moves by changing `coming` to `link`.
 * `later` is read only while the page is unfinished.
 */
const link = (
  name: string,
  href: string,
  description: string,
  later?: string
): NavLink => ({
  name,
  href,
  description,
  later,
});

const planned = (...page: Parameters<typeof link>): NavLink => ({
  ...link(...page),
  planned: true,
});

const coming = (...page: Parameters<typeof link>): NavLink => ({
  ...link(...page),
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
    brief: "Warnings, hazards, how to prepare",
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
          link(
            "All GMS alerts",
            "/alerts/bulletins",
            "Green-level alerts issued by GMS for nine hazards"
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
            "Warnings and forecasts on your phone",
            "There is no GMS phone app to download yet; get alerts through the channels on this site."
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
    brief: "Forecasts, satellite, tropics",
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
            "Rain and wind over the next six hours",
            "There is no forecast for the next six hours yet; read today's forecast."
          ),
          link(
            "Issued forecasts",
            "/weather/issued",
            "Every forecast and marine forecast GMS has issued"
          ),
          coming(
            "Product archive",
            "/weather/archive",
            "Past forecasts, warnings and bulletins",
            "Past warnings and bulletins cannot yet be searched in one place."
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
          coming(
            "Radar",
            "/weather/radar",
            "Rainfall over Grenada right now",
            "This site shows no rain radar yet; the satellite picture is the closest view."
          ),
          link(
            "Satellite",
            "/weather/satellite",
            "Cloud and storms across the region"
          ),
          coming(
            "Lightning",
            "/weather/lightning",
            "Recent lightning strikes around the islands",
            "Lightning strikes are not mapped here yet."
          ),
          coming(
            "Rainfall",
            "/weather/rainfall",
            "Rain totals from the last 24 hours",
            "Rain totals for the last 24 hours are not shown yet."
          ),
          planned(
            "Audio forecast",
            "/weather/audio",
            "Listen to the latest forecast",
            "There is no page of audio forecasts yet."
          ),
          planned(
            "Video forecast",
            "/weather/video",
            "Watch the latest weather briefing",
            "There is no page of video briefings yet."
          ),
          link(
            "All observations",
            "/weather/observations",
            "Latest readings from across the network"
          ),
        ],
      },
      {
        heading: "Tropical weather",
        links: [
          link(
            "Tropical Weather Outlook",
            "/weather/tropics",
            "Systems that could affect us in the next seven days"
          ),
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
            "Five-day dust outlook and visibility",
            "There is no dust outlook yet; GMS dust alerts appear under Alerts."
          ),
          coming(
            "UV index",
            "/weather/uv",
            "How strong the sun is today",
            "No UV figure for today is published here yet."
          ),
          coming(
            "Heat index",
            "/weather/heat",
            "How hot it feels, and when to take care",
            "No heat index for today is published here yet; GMS heat alerts appear under Alerts."
          ),
        ],
      },
      {
        heading: "Maps & models",
        links: [
          planned(
            "Interactive map",
            "/weather/map",
            "Satellite, radar, rain and wind on one map",
            "There is no single map of satellite, radar, rain and wind yet."
          ),
          coming(
            "Model guidance",
            "/weather/models",
            "The numerical guidance behind the forecast",
            "Forecast model charts are not shown here yet."
          ),
          coming(
            "Surface analysis",
            "/weather/analyses",
            "The features driving today's weather",
            "The surface chart is not shown here yet."
          ),
        ],
      },
      {
        heading: "Observations",
        links: [
          coming(
            "Stations",
            "/weather/observations/stations",
            "Every station, what it measures and where",
            "The list of weather stations and what each one measures is not ready."
          ),
          coming(
            "Weather cameras",
            "/weather/observations/cameras",
            "Live views of sky and sea",
            "There are no weather cameras to view yet."
          ),
          coming(
            "Water levels",
            "/weather/observations/water-levels",
            "River and coastal water level sensors",
            "River and sea level readings are not shown yet."
          ),
          coming(
            "Upper air",
            "/weather/observations/upper-air",
            "Soundings through the atmosphere",
            "Soundings are not shown here yet."
          ),
          coming(
            "School stations",
            "/weather/observations/school-stations",
            "Student-run stations in the network",
            "No school station sends readings to this site yet."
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
    brief: "Sea state, tides, safety",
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
            "Conditions by zone within 12 nautical miles",
            "There is no zone by zone forecast yet; read the marine forecast."
          ),
          coming(
            "Sea conditions",
            "/marine/sea-conditions",
            "Observed sea state around the islands",
            "Observed sea state is not shown yet."
          ),
          coming(
            "Waves & swell",
            "/marine/wave-swell",
            "Significant height, period and direction",
            "A separate wave and swell page is not ready; the marine forecast gives both."
          ),
          link("Tides", "/marine/tides", "Predicted high and low water"),
          coming(
            "Nearshore wave model",
            "/marine/wave-model",
            "High-resolution wave modelling",
            "Detailed wave model maps are not shown yet."
          ),
          link(
            "Small craft alerts and warnings",
            "/marine/small-craft",
            "Marine alerts and warnings for small vessels"
          ),
          link(
            "Fisher's forecast",
            "/marine/fishing",
            "Sea, wind and weather for a day's fishing"
          ),
        ],
      },
      {
        heading: "Beaches",
        links: [
          coming(
            "Beach conditions",
            "/marine/beaches",
            "Surf, UV and water quality at popular beaches",
            "There are no beach by beach conditions yet."
          ),
        ],
      },
      {
        heading: "Ocean",
        links: [
          coming(
            "Sea temperature",
            "/marine/ocean/sea-temperature",
            "How warm the water is, and against normal",
            "Sea temperature is not shown yet."
          ),
          coming(
            "Coral heat stress",
            "/marine/ocean/coral",
            "Bleaching risk for Grenada's reefs",
            "Reef bleaching risk is not shown yet."
          ),
        ],
      },
      {
        heading: "Sargassum",
        links: [
          coming(
            "Sargassum outlook",
            "/marine/sargassum",
            "Where seaweed may reach the coast",
            "There is no seaweed outlook yet."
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
    brief: "Outlooks, data and records",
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
            "Dry-spell status across the tri-island state",
            "No current dry spell status is published here yet."
          ),
          coming(
            "Climate dashboard",
            "/climate/dashboard",
            "Rain, temperature and sea at a glance",
            "There is no one page view of rain, temperature and sea yet."
          ),
          coming(
            "Seasonal outlook",
            "/climate/seasonal",
            "Rainfall and temperature for the months ahead",
            "No outlook for the months ahead is published here yet."
          ),
          link(
            "El Niño & La Niña",
            "/climate/enso",
            "How the Pacific shapes our seasons"
          ),
          link(
            "GMS Weather Brief",
            "/climate/newsletter",
            "Daily alerts, forecast and posts by email"
          ),
        ],
      },
      {
        heading: "Grenada's climate",
        links: [
          coming(
            "Climate normals",
            "/climate/normals",
            "What a typical month looks like",
            "The table of a typical month is not ready."
          ),
          link(
            "Weather by month",
            "/climate/by-month",
            "What to expect each month of the year"
          ),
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
        heading: "Data",
        links: [
          coming(
            "Rainfall",
            "/climate/rainfall",
            "Monthly and daily totals",
            "Monthly and daily rain totals do not have their own page yet."
          ),
          coming(
            "Temperature",
            "/climate/temperature",
            "Highs, lows and averages",
            "Highs, lows and averages do not have their own page yet."
          ),
          link(
            "Historical data",
            "/climate/historical",
            "Past observations through the record"
          ),
          coming(
            "Records",
            "/climate/records",
            "Hottest, wettest and windiest on record",
            "The hottest, wettest and windiest records are not listed yet."
          ),
          link(
            "Request data",
            "/climate/data-request",
            "Climate data for research or business"
          ),
          coming(
            "Publications",
            "/climate/publications",
            "Reports, bulletins and studies",
            "Reports and studies are not collected here yet."
          ),
        ],
      },
    ],
  },
  {
    label: "Services",
    href: "/services",
    brief: "Aviation, data and API",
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
          link(
            "METAR and TAF",
            "/services/aviation/metar-taf",
            "Current observations and terminal forecasts"
          ),
          coming(
            "Flight winds",
            "/services/aviation/flight-winds",
            "Wind and temperature at flight levels",
            "Winds and temperatures at flight levels are not shown here yet."
          ),
          coming(
            "Significant weather",
            "/services/aviation/sigwx",
            "Regional significant weather",
            "Regional significant weather charts are not shown here yet."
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
            "Rainfall and dry-spell outlooks for growers",
            "There is no forecast written for growers yet."
          ),
        ],
      },
      {
        heading: "Tourism & events",
        links: [
          coming(
            "Visitor weather",
            "/services/tourism",
            "Planning weather for visitors",
            "There is no page written for visitors yet; the daily forecast covers the islands."
          ),
          coming(
            "Event forecasts",
            "/services/tourism/events",
            "Venue forecasts for Grenada's calendar",
            "There are no forecasts for particular events yet."
          ),
        ],
      },
      {
        heading: "Health",
        links: [
          coming(
            "Health weather",
            "/services/health",
            "Heat, dust and air-quality guidance",
            "There is no health guidance page yet."
          ),
        ],
      },
      {
        heading: "Roads & transport",
        links: [
          planned(
            "Roads & transport",
            "/services/roads-transport",
            "Flooding, landslides and travel after heavy rain",
            "There is no page on road conditions after heavy rain yet."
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
    brief: "Stories and explainers",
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
        heading: "News from the desk",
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
        heading: "Understand the weather",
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
          link(
            "How forecasts are made",
            "/explore/how-forecasts-are-made",
            "From observation to bulletin"
          ),
          link("Glossary", "/explore/glossary", "The terms we use"),
          link("FAQs", "/explore/faqs", "Common questions about our services"),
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
        heading: "Schools & kids",
        links: [
          link(
            "School resources",
            "/explore/school",
            "Lesson material about Grenada's weather"
          ),
          link(
            "Weather quiz",
            "/explore/quiz",
            "Test what you know about the weather"
          ),
          coming(
            "Downloads",
            "/explore/downloads",
            "Forms, posters and guides to keep",
            "There are no forms or posters to download yet."
          ),
        ],
      },
    ],
  },
  {
    label: "About",
    href: "/about",
    brief: "Our service, people and contacts",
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
            "How meteorology in Grenada developed",
            "The history of the service is not written yet."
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
            "Where our observations come from",
            "The description of our observing network is not ready."
          ),
        ],
      },
      {
        heading: "Who we work with",
        links: [
          link(
            "Disaster management",
            "/about/disaster-management",
            "Hazard briefings for planners and responders"
          ),
          coming(
            "Construction",
            "/about/construction",
            "Wind and rain windows for site planning",
            "There is no page for building site planning yet."
          ),
          link(
            "Education",
            "/about/education",
            "Weather resources for schools"
          ),
          coming(
            "Media",
            "/about/media",
            "Broadcast-ready data, graphics and interviews",
            "There is no media kit yet; reach GMS through Contact."
          ),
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
            "How well our forecasts verify",
            "No scores for past forecasts are published yet."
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

/** Whether an address is a page the navigation marks as not ready. */
export function isUnfinishedPath(path: string): boolean {
  return NAV_SECTIONS.some((section) =>
    sectionLinks(section).some(
      (entry) => entry.href === path && isComing(entry)
    )
  );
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
