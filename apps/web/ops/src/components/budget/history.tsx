import type {
  BudgetDecisionPublic,
  BudgetRequestPublic,
} from "@barrelsgd/api-client";
import { money, STATE_WORDS, STEP_WORDS } from "@/lib/budget/words";
import { when } from "@/lib/report-format";

const who = (name: string | null, deputy: boolean) =>
  `${name ?? "a former account"}${deputy ? ", as deputy" : ""}`;

/** A step without a decision. */
const OPEN: ReadonlySet<string> = new Set(["pending", "waiting"]);

/** The three steps of the round that runs now. */
export function Steps({ request }: Readonly<{ request: BudgetRequestPublic }>) {
  const over = request.status === "rejected" || request.status === "cancelled";
  return (
    <ol className="divide-y">
      {request.steps.map((step) => (
        <li className="space-y-1 py-3" key={step.step}>
          <p className="font-semibold">{STEP_WORDS[step.step]}</p>
          <p className="break-words">
            {over && OPEN.has(step.state)
              ? "Not asked any more"
              : STATE_WORDS[step.state]}
            {step.decided_at && step.state !== "not_needed"
              ? `, ${when(step.decided_at)}, by ${who(step.decided_by_name, step.by_deputy)}`
              : ""}
          </p>
          {step.note ? (
            <p className="break-words whitespace-pre-wrap">{step.note}</p>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function Past({ one }: Readonly<{ one: BudgetDecisionPublic }>) {
  return (
    <li className="space-y-1 py-3">
      <p className="break-words">
        <span className="font-semibold">
          {STEP_WORDS[one.step]}: {STATE_WORDS[one.decision]}
        </span>
        <br />
        {when(one.decided_at)}, by {who(one.decided_by_name, one.by_deputy)}, on{" "}
        {money(one.requested_amount_minor, one.currency)}
      </p>
      {one.note ? (
        <p className="break-words whitespace-pre-wrap">{one.note}</p>
      ) : null}
    </li>
  );
}

/** What was decided before it was sent back; nothing when it never was. */
export function Earlier({
  request,
}: Readonly<{ request: BudgetRequestPublic }>) {
  const past = request.decisions.filter(
    ({ decision, round }) => round < request.round && decision !== "not_needed"
  );
  return past.length > 0 ? (
    <section aria-labelledby="earlier">
      <h2 className="text-lg font-semibold" id="earlier">
        Before it was changed
      </h2>
      <ol className="divide-y">
        {past.map((one) => (
          <Past key={one.id} one={one} />
        ))}
      </ol>
    </section>
  ) : null;
}
