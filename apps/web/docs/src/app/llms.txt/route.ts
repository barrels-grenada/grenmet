import { llmsTxtResponse } from "@barrelsgd/ui/lib/llms-txt";
import { allHurricanepages } from "content-collections";
import { env } from "@/lib/env";
import { buildLlmsText } from "@/lib/llms-txt";

// The site is a static export: this route is prerendered to out/llms.txt at build time.
export const dynamic = "force-static";

export function GET(): Response {
  return llmsTxtResponse(
    buildLlmsText(
      env.NEXT_PUBLIC_SITE_URL,
      allHurricanepages.map((page) => ({
        path: page._meta.path,
        title: page.title,
        description: page.description,
      }))
    )
  );
}
