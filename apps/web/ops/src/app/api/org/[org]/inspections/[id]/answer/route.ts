import { handleAction } from "@/lib/action-route";
import { answerSchema } from "@/lib/inspections/answer";
import { NOT_YOURS_PLAIN, recordAnswer } from "@/lib/inspections/data";
import { RESULT_WORDS, SEVERITY_WORDS } from "@/lib/inspections/words";
import { keptTextPage } from "@/lib/kept-text";
import { wantsJson } from "@/lib/request-guards";

export const dynamic = "force-dynamic";

const LABELS = new Map([
  ["answer", "What you chose"],
  ["value", "Answer"],
  ["note", "Note"],
  ["severity", "How serious"],
  ["severity_reason", "Why it is lower than the checklist says"],
  ["location", "Where"],
  ["immediate_action", "What you did at once"],
]);

const CHOICE = "choice:";
const PRESSED = new Map<unknown, string>(Object.entries(RESULT_WORDS));

const LEVELS = new Map<unknown, string>(Object.entries(SEVERITY_WORDS));

/** The form with its pressed button and its level in words. A typed value has its own field. */
function inWords(raw: unknown) {
  const form = (raw ?? {}) as Record<string, unknown>;
  const { answer } = form;
  const chosen =
    typeof answer === "string" && answer.startsWith(CHOICE)
      ? answer.slice(CHOICE.length)
      : PRESSED.get(answer);
  return { ...form, answer: chosen, severity: LEVELS.get(form.severity) };
}

/** Save one answer. FastAPI checks `inspections.inspections.write`. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; org: string }> }
) {
  const { id, org } = await params;
  const back = `/${encodeURIComponent(org)}/inspections/${encodeURIComponent(id)}`;
  const refusedPage = keptTextPage(back, (name) => LABELS.get(name));
  return handleAction(
    request,
    Promise.resolve({ org }),
    answerSchema,
    "inspection-answer",
    (token, slug, input) => recordAnswer(token, slug, id, input),
    back,
    undefined,
    wantsJson(request)
      ? undefined
      : (refusal) =>
          refusedPage({
            ...refusal,
            message: refusal.now ? NOT_YOURS_PLAIN : refusal.message,
            raw: inWords(refusal.raw),
          })
  );
}
