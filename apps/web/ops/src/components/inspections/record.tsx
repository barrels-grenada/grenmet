import type {
  Criterion,
  FindingPublic,
  InspectionDetail,
} from "@barrelsgd/api-client";
import { CircleCheck, CircleX, Minus } from "lucide-react";
import { Photos } from "@/components/photo-field";
import type { Shown } from "@/lib/inspections/answer";
import { RESULT_WORDS, SEVERITY_WORDS } from "@/lib/inspections/words";
import { shortDay, when } from "@/lib/report-format";

/** The number with its unit, the choice or the text; null for a plain judgement. */
export function valueWords(criterion: Criterion, answer: Shown) {
  return answer.number == null
    ? (answer.choice ?? answer.text)
    : [String(answer.number), criterion.unit].filter(Boolean).join(" ");
}

/** What was answered, in words: the value where the point asks for one. */
export function answerWords(criterion: Criterion, answer: Shown) {
  const judged = RESULT_WORDS[answer.result];
  if (answer.result === "not_applicable" || answer.result === "not_checked") {
    return judged;
  }
  const value = valueWords(criterion, answer);
  if (!value) return judged;
  return answer.result === "fail" ? `${value}, ${judged.toLowerCase()}` : value;
}

export function Answered({
  answer,
  criterion,
  photos,
}: Readonly<{
  answer: Shown;
  criterion: Criterion;
  /** `/api/photos/<org>`. */
  photos: string;
}>) {
  const judged = { fail: CircleX, pass: CircleCheck };
  const Icon =
    answer.result === "fail" || answer.result === "pass"
      ? judged[answer.result]
      : Minus;
  return (
    <div className="space-y-1">
      <p className="flex items-start gap-1.5 font-medium">
        <Icon aria-hidden="true" className="mt-1 size-4 shrink-0" />
        <span className="min-w-0 whitespace-pre-wrap">
          {answerWords(criterion, answer)}
        </span>
      </p>
      {answer.note ? (
        <p className="break-words whitespace-pre-wrap">{answer.note}</p>
      ) : null}
      {answer.immediate_action ? (
        <p className="break-words whitespace-pre-wrap">
          Done at once: {answer.immediate_action}
        </p>
      ) : null}
      <Photos about={criterion.label} address={photos} ids={answer.photo_ids} />
    </div>
  );
}

function Finding({ finding }: { finding: FindingPublic }) {
  const solved = finding.status === "solved" || finding.status === "accepted";
  return (
    <li className="space-y-1 py-4">
      <p className="font-semibold break-words">{finding.title}</p>
      <p>
        {SEVERITY_WORDS[finding.severity]}
        {finding.location ? `, ${finding.location}` : ""}
      </p>
      {finding.description ? (
        <p className="break-words whitespace-pre-wrap">{finding.description}</p>
      ) : null}
      <p className="text-muted-foreground">
        {solved
          ? `Closed${finding.closed_at ? ` ${when(finding.closed_at)}` : ""}${finding.closed_by_name ? ` by ${finding.closed_by_name}` : ""}`
          : `To solve before ${shortDay(finding.solve_before)}`}
        {finding.work_order_number
          ? `. Work order ${finding.work_order_number}`
          : ""}
      </p>
      {finding.repairer_unknown && !finding.closed_by_repairer ? (
        <p>
          Work orders does not show this repair as done, so nobody knows who did
          it.
        </p>
      ) : null}
      {finding.closed_by_repairer ? (
        <p>The same person did the repair and marked it as solved.</p>
      ) : null}
    </li>
  );
}

export function Findings({ findings }: { findings: FindingPublic[] }) {
  return findings.length === 0 ? null : (
    <section aria-labelledby="faults">
      <h2 className="text-lg font-semibold" id="faults">
        Faults of this inspection
      </h2>
      <ul className="divide-y">
        {findings.map((finding) => (
          <Finding finding={finding} key={finding.id} />
        ))}
      </ul>
    </section>
  );
}

/** How it ended. "In order" is never said when a point was left out. */
export function Outcome({ inspection }: { inspection: InspectionDetail }) {
  const left = [
    [inspection.not_checked, "not checked"],
    [inspection.not_answered, "not answered"],
    [inspection.not_applicable, "not applying here"],
  ]
    .filter(([count]) => Boolean(count))
    .map(([count, words]) => `${count} ${words}`);
  const verdict = {
    fail:
      inspection.failed_count === 1
        ? "1 fault found"
        : `${inspection.failed_count ?? 0} faults found`,
    none: "No overall result",
    pass: "Everything checked is in order",
  };
  const { result } = inspection;
  return (
    <section
      aria-label="Result"
      className="bg-card space-y-1 rounded-md border p-4"
    >
      <p className="text-lg font-semibold">
        {verdict[result === "pass" || result === "fail" ? result : "none"]}
      </p>
      {left.length > 0 ? <p>Points {left.join(", ")}.</p> : null}
      <p>
        Signed {inspection.signature_name}
        {inspection.finished_at ? `, ${when(inspection.finished_at)}` : ""}
      </p>
    </section>
  );
}
