import type {
  AnswerPublic,
  Criterion,
  FindingPublic,
  InspectionDetail,
} from "@barrelsgd/api-client";
import { CircleCheck, CircleX, Minus } from "lucide-react";
import { Photos } from "@/components/photo-field";
import type { Shown, Viewer } from "@/lib/inspections/answer";
import { mayDecide } from "@/lib/inspections/answer";
import {
  answerWords,
  SEVERITY_WORDS,
  WHO_DECIDES,
} from "@/lib/inspections/words";
import { shortDay, when } from "@/lib/report-format";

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

/**
 * Faults that lost to another answer without anybody deciding it: the clock of a
 * phone can do that. They stand beside the answer that counts until somebody does.
 */
export function Undecided({
  criterion,
  faults,
  photos,
  viewer,
}: Readonly<{
  criterion: Criterion;
  faults: AnswerPublic[];
  photos: string;
  viewer: Viewer;
}>) {
  const open = faults.filter((fault) => mayDecide(fault, viewer)).length;
  return faults.length === 0 ? null : (
    <section
      aria-label={`Fault to decide about: ${criterion.label}`}
      className="space-y-2 border-l-2 pl-3"
    >
      {faults.map((fault) => (
        <div className="space-y-1" key={fault.client_key}>
          <p>
            Reported too, {when(fault.client_time)}
            {fault.answered_by_name ? ` by ${fault.answered_by_name}` : ""}:
          </p>
          <Answered answer={fault} criterion={criterion} photos={photos} />
          {fault.location ? (
            <p className="break-words">{fault.location}</p>
          ) : null}
        </div>
      ))}
      {open > 0 ? (
        <p>
          The other answer counts now, but nobody has decided about this. Look
          at both and answer the point again, also when the other answer is
          right.
        </p>
      ) : null}
      {open < faults.length ? <p>{WHO_DECIDES}</p> : null}
    </section>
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
