import type { CaseDetail, CaseStatus } from "@barrelsgd/api-client";
import { Check, Circle, CircleCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Fold, Section, TextField } from "@/components/safety/parts";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { seenPrint } from "@/lib/safety/seen";
import { latestRisk, STEPS, stepName, when } from "@/lib/safety/words";
import type { Rights } from "@/lib/safety/work";
import { closeChecks, mayCloseAsNoRisk } from "@/lib/safety/work";

/** Where the issue stands: six steps in order, each with its state in words. */
export function Steps({ issue }: { issue: CaseDetail }) {
  const current = STEPS.findIndex((s) => s.status === issue.status);
  return (
    <div className="space-y-2">
      <p className="text-sm">
        <strong>
          Step {current + 1} of {STEPS.length}: {stepName(issue.status)}
        </strong>
      </p>
      <ol aria-label="Steps" className="grid grid-cols-6 gap-1 sm:gap-2">
        {STEPS.map((step, i) => {
          const here = i === current;
          const waived =
            step.status === "investigating" &&
            issue.investigation?.status === "not_needed";
          let state = "to come";
          if (here) state = "now";
          else if (waived) state = "not needed";
          else if (i < current) state = "passed";
          return (
            <li
              aria-current={here ? "step" : undefined}
              className={`border-t-4 pt-1.5 text-xs ${
                i <= current
                  ? "border-primary dark:border-info"
                  : "border-border"
              } ${here ? "font-semibold" : "text-muted-foreground"}`}
              key={step.status}
            >
              <span className="sr-only lg:not-sr-only">{step.name}</span>
              <span className="sr-only">: {state}</span>
              {waived ? (
                <span aria-hidden="true" className="hidden lg:block">
                  Not needed
                </span>
              ) : null}
              {i < current && !waived ? (
                <Check
                  aria-hidden="true"
                  className="ml-1 hidden size-3.5 align-text-bottom lg:inline"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function MoveOn({
  api,
  children,
  issue,
  outline,
  to,
}: {
  api: string;
  children: ReactNode;
  issue: CaseDetail;
  outline?: boolean;
  to: CaseStatus;
}) {
  return (
    <SafetyForm action={`${api}/stage`} seen={seenPrint(issue, "stage")}>
      <input name="to" type="hidden" value={to} />
      <SafetySubmit outline={outline}>{children}</SafetySubmit>
    </SafetyForm>
  );
}

const JUMP = "font-medium underline underline-offset-4";

/** For somebody who reads, and perhaps decides, but does not work on issues. */
function ReadOnly({ rights }: { rights: Rights }) {
  return (
    <p className="border-border max-w-prose border-l-4 pl-3 text-sm">
      {rights.accept || rights.approve
        ? "You can read this issue and take the decisions below that wait for you. Your role does not let you change anything else."
        : "You can read this issue. Your role does not let you change it."}
    </p>
  );
}

/** The one thing to do now, with the button that does it. */
export function NextStep({
  api,
  issue,
  rights,
}: {
  api: string;
  issue: CaseDetail;
  rights: Rights;
}) {
  if (!rights.write) return <ReadOnly rights={rights} />;
  let text: ReactNode;
  let moves: ReactNode = null;
  const decided = ["approved", "not_needed"].includes(
    issue.investigation?.status ?? ""
  );
  switch (issue.status) {
    case "reported":
      text = "Read the report. Then start the assessment to rate the risk.";
      moves = (
        <MoveOn api={api} issue={issue} to="assessing">
          Start the assessment
        </MoveOn>
      );
      break;
    case "assessing":
      text = latestRisk(issue, "initial") ? (
        "The risk is rated. Start an investigation to find the cause. If none is needed, record that under Investigation; then the corrective actions can start."
      ) : (
        <>
          <a className={JUMP} href="#risk">
            Rate the risk
          </a>{" "}
          before any measures. Then decide whether to investigate.
        </>
      );
      moves = (
        <>
          <MoveOn
            api={api}
            issue={issue}
            outline={decided || !latestRisk(issue, "initial")}
            to="investigating"
          >
            Start the investigation
          </MoveOn>
          {decided ? (
            <MoveOn api={api} issue={issue} to="actions">
              Go on to corrective actions
            </MoveOn>
          ) : null}
        </>
      );
      break;
    case "investigating":
      if (decided) {
        text = "The investigation is decided. Go on to the corrective actions.";
        moves = (
          <MoveOn api={api} issue={issue} to="actions">
            Go on to corrective actions
          </MoveOn>
        );
      } else {
        text = (
          <>
            {issue.investigation?.status === "submitted"
              ? "The investigation waits for approval. "
              : "Write the investigation and send it for approval. "}
            <a className={JUMP} href="#investigation">
              Open the investigation
            </a>
          </>
        );
      }
      break;
    case "actions":
      text = issue.actions.length ? (
        "Carry out the corrective actions and have each one checked. Then watch whether they work."
      ) : (
        <>
          <a className={JUMP} href="#actions">
            Add the corrective actions
          </a>
          , each with a person and a date.
        </>
      );
      moves = (
        <MoveOn
          api={api}
          issue={issue}
          outline={issue.actions.some((a) => a.status !== "verified")}
          to="monitoring"
        >
          Start monitoring
        </MoveOn>
      );
      break;
    case "monitoring":
      text = (
        <>
          Watch whether the measures work,{" "}
          <a className={JUMP} href="#risk">
            rate the risk again
          </a>
          , then close the issue. If they do not work, go back to the corrective
          actions.
        </>
      );
      moves = (
        <MoveOn api={api} issue={issue} outline to="actions">
          Back to corrective actions
        </MoveOn>
      );
      break;
    default:
      text = issue.closed_no_risk
        ? "Closed because no risk was found."
        : "Nothing more to do. The issue is closed and locked.";
  }
  return (
    <section
      aria-labelledby="next-title"
      className="bg-secondary dark:bg-muted space-y-3 rounded-lg p-4"
    >
      <h2 className="font-semibold" id="next-title">
        What to do now
      </h2>
      <p className="max-w-prose text-sm">{text}</p>
      {moves ? <div className="flex flex-wrap gap-3">{moves}</div> : null}
    </section>
  );
}

export function Closing({
  api,
  issue,
  rights,
}: {
  api: string;
  issue: CaseDetail;
  rights: Rights;
}) {
  const seen = seenPrint(issue, "stage");
  if (issue.status === "closed") {
    return (
      <Section
        id="close"
        title={rights.close ? "Open the issue again" : "Closed"}
      >
        <p className="text-sm wrap-anywhere">
          {issue.closed_no_risk ? "Closed as no risk found" : "Closed"}
          {issue.closed_at ? `, ${when(issue.closed_at)}` : ""}
        </p>
        {issue.close_reason ? (
          <p className="max-w-prose text-sm wrap-anywhere">
            <strong>Reason for closing:</strong> {issue.close_reason}
          </p>
        ) : null}
        {rights.close ? (
          <>
            <p className="max-w-prose text-sm">
              The issue goes back to the risk assessment. Its investigation and
              the risk after the measures must be decided again.
            </p>
            <SafetyForm action={`${api}/reopen`} seen={seen}>
              <TextField
                id="reopen-reason"
                label="Why is it opened again?"
                max={1000}
                name="reason"
                required
                rows={3}
              />
              <SafetySubmit>Open the issue again</SafetySubmit>
            </SafetyForm>
          </>
        ) : (
          <p className="max-w-prose text-sm">
            Somebody with the right to close issues can open it again.
          </p>
        )}
      </Section>
    );
  }
  const checks = closeChecks(issue);
  const ready = checks.every((c) => c.done);
  return (
    <Section id="close" title="Close the issue">
      <ul className="space-y-1 text-sm">
        {checks.map((c) => (
          <li className="flex gap-2" key={c.text}>
            {c.done ? (
              <CircleCheck
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0"
              />
            ) : (
              <Circle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            )}
            <span>
              <strong>{c.done ? "Done:" : "To do:"}</strong> {c.text}
            </span>
          </li>
        ))}
      </ul>
      {rights.close ? null : (
        <p className="max-w-prose text-sm">
          Somebody with the right to close issues can close it.
        </p>
      )}
      {ready && rights.close ? (
        <SafetyForm action={`${api}/close`} afterOthers seen={seen}>
          <TextField
            id="close-reason"
            label="Closing note"
            max={1000}
            name="reason"
            rows={2}
          />
          <SafetySubmit>Close the issue</SafetySubmit>
        </SafetyForm>
      ) : null}
      {!ready && rights.close && mayCloseAsNoRisk(issue) ? (
        <Fold title="No risk found? Close it with a reason">
          <SafetyForm action={`${api}/close`} afterOthers seen={seen}>
            <input name="no_risk" type="hidden" value="yes" />
            <TextField
              id="no-risk-reason"
              label="Why is there no risk?"
              max={1000}
              name="reason"
              required
              rows={3}
            />
            <SafetySubmit outline>Close as no risk found</SafetySubmit>
          </SafetyForm>
        </Fold>
      ) : null}
    </Section>
  );
}
