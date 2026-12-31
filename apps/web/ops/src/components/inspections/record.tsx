import type {
  AnswerPublic,
  Criterion,
  FindingPublic,
  InspectionDetail,
} from "@barrelsgd/api-client";
import { CircleCheck, CircleX, Minus } from "lucide-react";
import { Photos } from "@/components/photo-field";
import type { Settled, Shown, Viewer } from "@/lib/inspections/answer";
import { byWhom, mayDecide, settled } from "@/lib/inspections/answer";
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
            {byWhom(fault, viewer)}:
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

/** The place and the level of a fault, as far as they were given. */
const whereAndHow = (fault: AnswerPublic) =>
  [fault.severity ? SEVERITY_WORDS[fault.severity] : null, fault.location]
    .filter(Boolean)
    .join(", ");

/** What became of one fault. When it was decided is the server's own time. */
function SettledFault({
  criterion,
  item: { by, fault },
  photos,
  viewer,
}: Readonly<{
  criterion: Criterion;
  item: Settled;
  photos: string;
  viewer: Viewer;
}>) {
  const where = whereAndHow(fault);
  return (
    <div className="space-y-1">
      <p>
        A fault was reported here, {when(fault.client_time)}
        {byWhom(fault, viewer)}:
      </p>
      <Answered answer={fault} criterion={criterion} photos={photos} />
      {where ? <p className="break-words">{where}</p> : null}
      {by ? (
        <>
          <p>
            {by.result === "fail" ? "Answered again" : "Decided otherwise"},{" "}
            {when(by.received_at)}
            {byWhom(by, viewer)}: {answerWords(criterion, by)}
          </p>
          {by.note ? (
            <p className="break-words whitespace-pre-wrap">{by.note}</p>
          ) : null}
        </>
      ) : (
        <p>Another answer counted. Nobody decided about this fault.</p>
      )}
    </div>
  );
}

/** The faults that do not count any more stay on the record, with who decided. */
export function SettledFaults({
  criterion,
  inspection,
  photos,
  viewer,
}: Readonly<{
  criterion: Criterion;
  inspection: InspectionDetail;
  photos: string;
  viewer: Viewer;
}>) {
  const faults = settled(inspection, criterion.key);
  if (faults.length === 0) return null;
  // Of what others reported some see only that it was reported and decided.
  const open = faults.filter(({ fault }) => mayDecide(fault, viewer));
  const hidden = faults.filter(({ fault }) => !mayDecide(fault, viewer));
  return (
    <section
      aria-label={`Reported before: ${criterion.label}`}
      className="space-y-3 border-l-2 pl-3"
    >
      {hidden.length > 0 ? (
        <p>
          {hidden.every(({ by }) => by)
            ? "A fault was reported here, and somebody decided about it."
            : "A fault was reported here, and another answer counted."}
        </p>
      ) : null}
      {open.map((item) => (
        <SettledFault
          criterion={criterion}
          item={item}
          key={item.fault.client_key}
          photos={photos}
          viewer={viewer}
        />
      ))}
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
  const otherwise = inspection.sections
    .flatMap((section) => section.criteria)
    .filter(({ key }) =>
      settled(inspection, key).some(({ by }) => by?.result !== "fail")
    ).length;
  return (
    <section
      aria-label="Result"
      className="bg-card space-y-1 rounded-md border p-4"
    >
      <p className="text-lg font-semibold">
        {verdict[result === "pass" || result === "fail" ? result : "none"]}
      </p>
      {left.length > 0 ? <p>Points {left.join(", ")}.</p> : null}
      {otherwise > 0 ? (
        <p>
          A fault was also reported at {otherwise}{" "}
          {otherwise === 1 ? "point" : "points"}, and another answer counts
          there. See below.
        </p>
      ) : null}
      <p>
        Signed {inspection.signature_name}
        {inspection.finished_at ? `, ${when(inspection.finished_at)}` : ""}
      </p>
    </section>
  );
}
