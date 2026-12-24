import { findPasses } from "@/lib/passes/data";
import { findSchema } from "@/lib/passes/inputs";
import { question } from "@/lib/passes/question";
import { STATUS_WORDS } from "@/lib/passes/words";

export const dynamic = "force-dynamic";

/** Find passes by name, company or number. FastAPI checks `passes.applications.read`. */
export const POST = question(
  findSchema,
  "pass-find",
  "passes/find",
  findPasses,
  ({ count, data }) => {
    const more = count > data.length;
    return {
      links: data.map((pass) => ({
        id: pass.id,
        words: `${pass.applicant_name}, ${pass.company}: ${pass.number ? `${pass.number}, ` : ""}${STATUS_WORDS[pass.status]}`,
      })),
      text: more
        ? `${count} found. These are the newest ${data.length}: search for more letters to see fewer.`
        : `${count} found.`,
    };
  }
);
