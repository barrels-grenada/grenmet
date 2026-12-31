// The collections of the Met Office Resource Centre: the front page, the left
// menu, and previous and next all work from this list, so a later collection may
// come from another source than the MDX pages. Server side only (it reads the
// page manifest). A test fails when a page is in no chapter, so a new page
// cannot be left out of the menu.

import { docsPageHref, docsPages } from "./pages";

export interface DocsNavItem {
  href: string;
  label: string;
}

export interface DocsNavChapter {
  items: DocsNavItem[];
  title: string;
}

export interface DocsCollection {
  chapters: DocsNavChapter[];
  /** The page that opens the collection. */
  href: string;
  /** One line saying what is in it. */
  summary: string;
  title: string;
}

interface CollectionSpec {
  chapters: { paths: string[]; title: string }[];
  summary: string;
  title: string;
}

const COLLECTIONS: CollectionSpec[] = [
  {
    title: "Tropical Cyclone Emergency Plan",
    summary:
      "Department responsibilities, preparations and actions before, during and after a tropical cyclone.",
    chapters: [
      {
        title: "About the plan",
        paths: [
          "hurricane-plan",
          "objectives",
          "forecast-for-season",
          "representation",
          "useful-terms-definitions",
        ],
      },
      {
        title: "Before the season",
        paths: [
          "pre-season/general",
          "pre-season/administration",
          "pre-season/air-traffic",
          "pre-season/cfr",
          "pre-season/maintenance",
          "pre-season/met-department",
          "pre-season/security",
        ],
      },
      {
        title: "When a warning is issued",
        paths: [
          "warning-issued/administration",
          "warning-issued/air-traffic",
          "warning-issued/airport-tenants",
          "warning-issued/carriacou",
          "warning-issued/cfr",
          "warning-issued/eccaa",
          "warning-issued/maintenance",
          "warning-issued/met-department",
          "warning-issued/operation",
          "warning-issued/security",
        ],
      },
      {
        title: "During the storm",
        paths: [
          "during-hurricane-storm",
          "special-operating-procedures/met-department",
        ],
      },
      { title: "After the storm", paths: ["after-hurricane-storm"] },
      {
        title: "Appendix",
        paths: ["appendix/emergency-personnel", "appendix/mbia-vehicles"],
      },
    ],
  },
  {
    title: "GMS Staff Guide",
    summary:
      "Practical guidance for weather products, observations, alerts and staff administration.",
    chapters: [
      {
        title: "Using the tools",
        paths: [
          "quickstart",
          "sdks",
          "taf-checks",
          "messages",
          "conversations",
          "contacts",
          "attachments",
        ],
      },
      {
        title: "Access and help",
        paths: ["authentication", "groups", "errors"],
      },
      { title: "Public data", paths: ["pagination", "webhooks"] },
    ],
  },
];

// "Warning issued actions: Security" reads as "Security" under its chapter.
const CHAPTER_PREFIX = /^(?:Pre-season|Warning issued) actions: /u;

function titleOf(path: string): string {
  const page = docsPages.find((entry) => entry.path === path);
  if (!page) {
    throw new Error(`Documentation chapter names a missing page: ${path}`);
  }
  return page.title;
}

export function docsCollections(): DocsCollection[] {
  return COLLECTIONS.map(({ chapters, summary, title }) => ({
    title,
    summary,
    href: docsPageHref(chapters[0]?.paths[0] ?? "index"),
    chapters: chapters.map((chapter) => ({
      title: chapter.title,
      items: chapter.paths.map((path) => ({
        href: docsPageHref(path),
        label: titleOf(path).replace(CHAPTER_PREFIX, ""),
      })),
    })),
  }));
}

/** The pages before and after this one, in menu order; the front page leads. */
export function docsNeighbours(path: string): {
  next?: { path: string; title: string };
  previous?: { path: string; title: string };
} {
  const order = [
    "index",
    ...COLLECTIONS.flatMap((collection) =>
      collection.chapters.flatMap((chapter) => chapter.paths)
    ),
  ];
  const at = order.indexOf(path);
  const page = (index: number) => {
    const found = order[index];
    return found ? { path: found, title: titleOf(found) } : undefined;
  };
  return at < 0 ? {} : { previous: page(at - 1), next: page(at + 1) };
}
