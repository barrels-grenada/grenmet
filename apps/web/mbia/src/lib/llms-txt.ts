// llms.txt (llmstxt.org) for the Grenada Airports Authority site: the fixed
// pages, each content section and every published page the sitemap lists.

import { llmsText } from "@barrelsgd/ui/lib/llms-txt";
import type { PageDoc } from "@/lib/content-utils";
import { SECTION_DESCRIPTIONS, SECTION_LABELS, SECTIONS } from "@/lib/nav";

const TRAILING_SLASHES = /\/+$/u;

/**
 * The hand-built pages (STATIC_ROUTES in sitemap-utils, less the home page and
 * privacy), with each page's own metadata title and description.
 */
const FIXED_PAGES = [
  {
    path: "/flights",
    title: "Flight Information",
    description:
      "Where to check arrivals and departures at Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport, Carriacou (CRU).",
  },
  {
    path: "/airports",
    title: "Our Airports",
    description:
      "The Grenada Airports Authority manages Maurice Bishop International Airport and Herbert A. Blaize Airport, and preserves the story of historic Pearls Airport.",
  },
  {
    path: "/airports/mbia",
    title: "Maurice Bishop International Airport (GND)",
    description:
      "Grenada's international gateway at Point Salines: flight information, services and everything you need at MBIA.",
  },
  {
    path: "/airports/herbert-a-blaize",
    title: "Herbert A. Blaize Airport, Carriacou (CRU)",
    description:
      "Herbert A. Blaize Airport near Hillsborough is Carriacou's aviation hub, linking the island with Grenada and neighbouring destinations.",
  },
  {
    path: "/airports/pearls",
    title: "Pearls Airport (Historic)",
    description:
      "Pearls Airport near Grenville was Grenada's first airport. No longer in operation, it remains a piece of aviation history.",
  },
  {
    path: "/contact",
    title: "Contact Us",
    description:
      "Phone, email and office locations at MBIA and Herbert A. Blaize Airport.",
  },
  {
    path: "/requests",
    title: "Requests",
    description:
      "Send the airport a request online, or look up the state of one you sent.",
  },
] as const;

export function buildLlmsText(
  pages: readonly PageDoc[],
  siteUrl: string
): string {
  const base = siteUrl.replace(TRAILING_SLASHES, "");
  const published = pages.filter((page) => !page.draft);
  return llmsText({
    name: "Grenada Airports Authority",
    summary:
      "Flight information, travel guidance and services for Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport, Carriacou (CRU), connecting you to Grenada and beyond.",
    sections: [
      {
        heading: "Pages",
        links: [
          { title: "Home", url: `${base}/` },
          ...FIXED_PAGES.map((page) => ({
            title: page.title,
            url: `${base}${page.path}`,
            description: page.description,
          })),
        ],
      },
      ...SECTIONS.map((section) => ({
        heading: SECTION_LABELS[section],
        links: [
          {
            title: SECTION_LABELS[section],
            url: `${base}/${section}`,
            description: SECTION_DESCRIPTIONS[section],
          },
          ...published
            .filter((page) => page.section === section)
            .map((page) => ({
              title: page.title,
              url: `${base}/${section}/${page.slug}`,
              description: page.dek,
            })),
        ],
      })),
      {
        heading: "Optional",
        links: [{ title: "Privacy", url: `${base}/privacy` }],
      },
    ],
  });
}
