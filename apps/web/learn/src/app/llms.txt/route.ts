import { llmsText, llmsTxtResponse } from "@barrelsgd/ui/lib/llms-txt";
import { absoluteUrl } from "@barrelsgd/ui/lib/seo";
import { env } from "@/env";
import { siteSections } from "@/lib/site-pages";

// Written once at build time (static export).
export const dynamic = "force-static";

export function GET(): Response {
  return llmsTxtResponse(
    llmsText({
      name: "Barrels Learn",
      summary:
        "Free short lessons from Barrels Grenada in CSEC Mathematics, CSEC Social Studies, CSEC Information Technology and Grenadian Creole.",
      details:
        "The exam lessons and questions are original and are not CXC past-paper questions. The Creole words come from automatic captions and may vary.",
      sections: siteSections.map(({ heading, pages }) => ({
        heading,
        links: pages.map(({ description, path, title }) => ({
          title,
          description,
          url: absoluteUrl(env.LEARN_SITE_URL, path),
        })),
      })),
    })
  );
}
