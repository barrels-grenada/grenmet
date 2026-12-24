import { checkNumber } from "@/lib/passes/data";
import { checkNumberSchema } from "@/lib/passes/inputs";
import { question } from "@/lib/passes/question";
import { checkWords } from "@/lib/passes/words";

export const dynamic = "force-dynamic";

/** Is this pass valid now? FastAPI checks `passes.cards.check`. */
export const POST = question(
  checkNumberSchema,
  "pass-check",
  "passes/check",
  checkNumber,
  (pass, { number }) => ({
    good: pass.valid,
    text: checkWords(pass, number.toUpperCase()),
  })
);
