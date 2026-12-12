import { llmsTxtResponse } from "@barrelsgd/ui/lib/llms-txt";
import { getBriefs, getPublishedArticles } from "@/lib/content";
import { COLLECTIONS } from "@/lib/discovery";
import { env } from "@/lib/env";
import { buildLlmsText } from "@/lib/llms-txt";

// The site is a static export: prerendered to out/llms.txt at build time.
export const dynamic = "force-static";

export function GET(): Response {
  return llmsTxtResponse(
    buildLlmsText(env.NEXT_PUBLIC_SITE_URL, {
      articles: getPublishedArticles(),
      briefs: getBriefs(),
      collections: COLLECTIONS,
    })
  );
}
