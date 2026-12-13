// llms.txt (llmstxt.org) for Barrels Documentation: every content page the
// sitemap lists, with its title and description.

import { llmsText } from "@barrelsgd/ui/lib/llms-txt";
import { absoluteUrl } from "@barrelsgd/ui/lib/seo";
import { pagePath } from "@/lib/sitemap";

export interface LlmsDocPage {
  readonly description: string;
  readonly path: string;
  readonly title: string;
}

export function buildLlmsText(
  siteUrl: string,
  pages: readonly LlmsDocPage[]
): string {
  return llmsText({
    name: "Barrels Documentation",
    summary: "Documentation for Barrels Grenada products and services.",
    sections: [
      {
        heading: "Pages",
        links: pages.map((page) => ({
          title: page.title,
          url: absoluteUrl(siteUrl, pagePath(page.path)),
          description: page.description,
        })),
        empty: "No pages are published yet.",
      },
    ],
  });
}
