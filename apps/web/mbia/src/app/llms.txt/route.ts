import { llmsTxtResponse } from "@barrelsgd/ui/lib/llms-txt";
import { getAllPages } from "@/lib/content";
import { env } from "@/lib/env";
import { buildLlmsText } from "@/lib/llms-txt";

// The site is a static export (output: "export"): written to out at build time.
export const dynamic = "force-static";

export function GET(): Response {
  return llmsTxtResponse(
    buildLlmsText(getAllPages(), env.NEXT_PUBLIC_SITE_URL)
  );
}
