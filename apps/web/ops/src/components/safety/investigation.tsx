import type {
  CaseDetail,
  ContributingFactorPublic,
  InvestigationPublic,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { Fold, Prose, Section, TextField } from "@/components/safety/parts";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { seenPrint } from "@/lib/safety/seen";
import type { Who } from "@/lib/safety/words";
import { FACTOR_CATEGORIES, when } from "@/lib/safety/words";
import type { Rights } from "@/lib/safety/work";
import { missingBeforeApproval } from "@/lib/safety/work";

interface Props {
  api: string;
  factors: readonly ContributingFactorPublic[];
  issue: CaseDetail;
  me: string;
  rights: Rights;
  who: Who;
}

const FOR_APPROVAL = "needed for approval";
const WHYS = [1, 2, 3, 4, 5] as const;

function Fact({ children, title }: { children: ReactNode; title: string }) {
  return (
    <div className="space-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function Written({ text }: { text: string | null }) {
  return text ? (
    <Prose>{text}</Prose>
  ) : (
    <p className="text-muted-foreground text-sm">Nothing written.</p>
  );
}

function groups<T extends { category: keyof typeof FACTOR_CATEGORIES }>(
  factors: readonly T[]
): [string, T[]][] {
  const found = new Map<string, T[]>();
  for (const factor of factors) {
    const name = FACTOR_CATEGORIES[factor.category];
    found.set(name, [...(found.get(name) ?? []), factor]);
  }
  return [...found];
}

/** The investigation to read: for the approver, and once it is decided. */
function Report({ investigation }: { investigation: InvestigationPublic }) {
  return (
    <div className="space-y-5">
      <Fact title="What happened">
        <Written text={investigation.what_happened} />
      </Fact>
      <Fact title="Unsafe acts">
        <Written text={investigation.unsafe_acts} />
      </Fact>
      <Fact title="Unsafe conditions">
        <Written text={investigation.unsafe_conditions} />
      </Fact>
      <Fact title="Contributing factors">
        {investigation.contributing_factors.length ? (
          <ul className="space-y-1 text-sm">
            {groups(investigation.contributing_factors).map(([name, list]) => (
              <li className="wrap-anywhere" key={name}>
                <span className="text-muted-foreground">{name}:</span>{" "}
                {list.map((f) => f.name).join(", ")}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground text-sm">None chosen.</p>
        )}
      </Fact>
      <Fact title="Five whys">
        {investigation.why_steps.length ? (
          <ol className="max-w-prose list-decimal space-y-2 pl-5 text-sm">
            {investigation.why_steps.map((step) => (
              <li
                className="wrap-anywhere"
                key={`${step.question}\n${step.answer}`}
              >
                <p className="font-medium">{step.question}</p>
                <p className="whitespace-pre-wrap">
                  {step.answer || "Not answered yet."}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted-foreground text-sm">None asked.</p>
        )}
      </Fact>
      <Fact title="Root cause">
        <Written text={investigation.root_cause} />
      </Fact>
    </div>
  );
}

function Factors({
  api,
  factors,
  issue,
}: Omit<Props, "me" | "rights" | "who">) {
  const chosen = new Set(
    issue.investigation?.contributing_factors.map((f) => f.id)
  );
  const offered = factors.filter(
    (f) => f.id && (f.is_active || chosen.has(f.id))
  );
  if (offered.length === 0) {
    return (
      <p className="text-muted-foreground max-w-prose text-sm">
        The list of contributing factors is ready after the first save. Save
        what happened, then choose them here.
      </p>
    );
  }
  return (
    <SafetyForm action={`${api}/factors`} seen={seenPrint(issue, "factors")}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {groups(offered).map(([name, list]) => (
          <fieldset className="min-w-0" key={name}>
            <legend className="text-sm font-semibold">{name}</legend>
            {list.map((f) => (
              <label
                className="flex min-h-11 items-center gap-2 text-sm wrap-anywhere"
                key={f.id}
              >
                <input
                  className="size-5 shrink-0"
                  defaultChecked={chosen.has(f.id ?? "")}
                  name={`factor_${f.id}`}
                  type="checkbox"
                  value="on"
                />
                <span className="min-w-0">
                  {f.name}
                  {f.is_active ? "" : " (no longer on the list)"}
                </span>
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <SafetySubmit outline>Save the factors</SafetySubmit>
    </SafetyForm>
  );
}

function Draft({ api, factors, issue }: Omit<Props, "me" | "rights" | "who">) {
  const draft = issue.investigation;
  const missing = missingBeforeApproval(issue);
  const answered = draft?.why_steps.length ?? 0;
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground max-w-prose text-sm">
        Each part is saved on its own, so two people can work on different parts
        at the same time.
      </p>
      <Fold open={!draft?.what_happened} title="1. What happened">
        <SafetyForm
          action={`${api}/happened`}
          seen={seenPrint(issue, "happened")}
        >
          <TextField
            hint="The facts in the order they happened. No blame."
            id="inv-happened"
            label="What happened"
            max={10_000}
            name="what_happened"
            rows={5}
            unless={FOR_APPROVAL}
            value={draft?.what_happened}
          />
          <TextField
            hint="What somebody did, or did not do, that made it possible."
            id="inv-acts"
            label="Unsafe acts"
            max={10_000}
            name="unsafe_acts"
            rows={3}
            value={draft?.unsafe_acts}
          />
          <TextField
            hint="What was wrong with the place, the equipment or the weather."
            id="inv-conditions"
            label="Unsafe conditions"
            max={10_000}
            name="unsafe_conditions"
            rows={3}
            value={draft?.unsafe_conditions}
          />
          <SafetySubmit outline>Save what happened</SafetySubmit>
        </SafetyForm>
      </Fold>
      <Fold
        open={Boolean(draft?.what_happened) && !chosenAny(issue)}
        title={`2. Contributing factors${chosenAny(issue) ? ` (${draft?.contributing_factors.length} chosen)` : ""}`}
      >
        <Factors api={api} factors={factors} issue={issue} />
      </Fold>
      <Fold
        open={Boolean(draft?.what_happened) && !draft?.root_cause}
        title={`3. Five whys and the root cause${answered ? ` (${answered} asked)` : ""}`}
      >
        <SafetyForm action={`${api}/whys`} seen={seenPrint(issue, "whys")}>
          <p className="text-muted-foreground max-w-prose text-sm">
            Ask why it happened. Then ask why about the answer, until you reach
            a cause that can be fixed. One is enough if it gets you there.
          </p>
          <ol className="space-y-4">
            {WHYS.map((n) => {
              const step = draft?.why_steps[n - 1];
              return (
                <li
                  className="border-border grid gap-3 border-l-4 pl-3 md:grid-cols-2"
                  key={n}
                >
                  <TextField
                    id={`why-${n}`}
                    label={`Why ${n}: the question`}
                    max={500}
                    name={`why${n}`}
                    rows={2}
                    unless={n === 1 ? FOR_APPROVAL : "optional"}
                    value={step?.question}
                  />
                  <TextField
                    id={`answer-${n}`}
                    label={`Why ${n}: the answer`}
                    max={2000}
                    name={`answer${n}`}
                    rows={2}
                    unless={n === 1 ? FOR_APPROVAL : "optional"}
                    value={step?.answer}
                  />
                </li>
              );
            })}
          </ol>
          <TextField
            id="root-cause"
            label="Root cause"
            max={10_000}
            name="root_cause"
            rows={3}
            unless={FOR_APPROVAL}
            value={draft?.root_cause}
          />
          <SafetySubmit outline>Save the whys and the root cause</SafetySubmit>
        </SafetyForm>
      </Fold>
      {missing.length ? (
        <p className="max-w-prose text-sm">
          <strong>Before you can send it for approval, save:</strong>{" "}
          {missing.join(", ")}.
        </p>
      ) : (
        <SafetyForm
          action={`${api}/submit`}
          afterOthers
          seen={seenPrint(issue, "review")}
        >
          <p className="max-w-prose text-sm">
            The investigation is complete. Only what is saved is sent. After you
            send it nobody can change it, and somebody who did not write it
            decides.
          </p>
          <SafetySubmit>Send for approval</SafetySubmit>
        </SafetyForm>
      )}
    </div>
  );
}

function chosenAny(issue: CaseDetail) {
  return Boolean(issue.investigation?.contributing_factors.length);
}

function Decide({ api, issue, me, rights }: Omit<Props, "factors" | "who">) {
  const seen = seenPrint(issue, "review");
  const { investigation } = issue;
  if (!investigation?.can_decide) {
    let why = "Somebody with the right to approve investigations must decide.";
    if (investigation?.submitted_by === me)
      why = "You sent this investigation, so somebody else must decide on it.";
    else if (rights.approve && issue.status === "investigating")
      why =
        "You wrote or changed part of this investigation, so somebody else must decide on it.";
    return (
      <p className="max-w-prose text-sm">
        <strong>Waiting for approval.</strong> {why}
      </p>
    );
  }
  return (
    <div className="border-warning space-y-4 rounded-md border p-3 sm:p-4">
      <h3 className="font-semibold">Approve this investigation?</h3>
      <SafetyForm action={`${api}/approve`} seen={seen}>
        <SafetySubmit>Approve the investigation</SafetySubmit>
      </SafetyForm>
      <Fold title="Send it back with a reason">
        <SafetyForm action={`${api}/return`} seen={seen}>
          <TextField
            id="return-reason"
            label="What must change?"
            max={1000}
            name="reason"
            required
            rows={3}
          />
          <SafetySubmit outline>Send it back</SafetySubmit>
        </SafetyForm>
      </Fold>
    </div>
  );
}

function isEmpty(investigation?: InvestigationPublic | null) {
  return !(
    investigation &&
    (investigation.what_happened ||
      investigation.unsafe_acts ||
      investigation.unsafe_conditions ||
      investigation.root_cause ||
      investigation.why_steps.length ||
      investigation.contributing_factors.length)
  );
}

/** " by Name, date", as far as FastAPI knows them. */
function by(
  who: Who,
  id?: string | null,
  name?: string | null,
  at?: string | null
) {
  return `${id ? ` by ${who(id, name)}` : ""}${at ? `, ${when(at)}` : ""}`;
}

function SentBack({
  investigation,
  who,
}: Pick<Props, "who"> & { investigation: InvestigationPublic }) {
  return investigation.return_reason ? (
    <div className="border-warning bg-warning/10 max-w-prose space-y-1 rounded-md border p-3 text-sm">
      <p>
        <strong>Sent back</strong>
        {by(
          who,
          investigation.returned_by,
          investigation.returned_by_name,
          investigation.returned_at
        )}
      </p>
      <Prose>{investigation.return_reason}</Prose>
    </div>
  ) : null;
}

function notSentWords(status: CaseDetail["status"]) {
  if (status === "investigating")
    return "It is being written and was not sent for approval yet.";
  return status === "reported" || status === "assessing"
    ? "Not started. It can be written once the issue is at the investigation step."
    : "No investigation was finished.";
}

/** While nobody sent it: the form at its step, elsewhere what is there. */
function NotSent(props: Props) {
  const { issue, who } = props;
  const { investigation } = issue;
  const sentBack = investigation ? (
    <SentBack investigation={investigation} who={who} />
  ) : null;
  if (issue.status === "investigating" && props.rights.write) {
    return (
      <>
        {sentBack}
        <Draft {...props} />
      </>
    );
  }
  return (
    <>
      <p className="text-muted-foreground max-w-prose text-sm">
        {notSentWords(issue.status)}
      </p>
      {sentBack}
      {investigation && !isEmpty(investigation) ? (
        <Report investigation={investigation} />
      ) : null}
    </>
  );
}

function Waived({
  investigation,
  who,
}: Pick<Props, "who"> & { investigation: InvestigationPublic }) {
  return (
    <div className="space-y-1">
      <p className="text-sm">
        <strong>No investigation is needed.</strong> Decided
        {by(
          who,
          investigation.decided_by,
          investigation.decided_by_name,
          investigation.decided_at
        )}
      </p>
      {investigation.no_investigation_reason ? (
        <Prose>{investigation.no_investigation_reason}</Prose>
      ) : null}
    </div>
  );
}

function Sent(props: Props & { investigation: InvestigationPublic }) {
  const { investigation, issue, who } = props;
  const approved = investigation.status === "approved";
  return (
    <>
      <p className="text-sm">
        <strong>{approved ? "Approved" : "Sent for approval"}</strong>
        {approved
          ? by(
              who,
              investigation.decided_by,
              investigation.decided_by_name,
              investigation.decided_at
            )
          : by(
              who,
              investigation.submitted_by,
              investigation.submitted_by_name,
              investigation.submitted_at
            )}
      </p>
      <Report investigation={investigation} />
      {approved || issue.status === "closed" ? null : <Decide {...props} />}
    </>
  );
}

function Waive({ api, issue }: Pick<Props, "api" | "issue">) {
  return (
    <Fold title="No investigation needed? Record why">
      <div className="space-y-3">
        <SafetyForm
          action={`${api}/waive`}
          afterOthers
          seen={seenPrint(issue, "review")}
        >
          <TextField
            id="waive-reason"
            label="Why is no investigation needed?"
            max={1000}
            name="reason"
            required
            rows={3}
          />
          <SafetySubmit outline>Record that none is needed</SafetySubmit>
        </SafetyForm>
      </div>
    </Fold>
  );
}

function Standing(props: Props) {
  const { investigation } = props.issue;
  if (!investigation || investigation.status === "draft") {
    return <NotSent {...props} />;
  }
  return investigation.status === "not_needed" ? (
    <Waived investigation={investigation} who={props.who} />
  ) : (
    <Sent {...props} investigation={investigation} />
  );
}

export function Investigation(props: Props) {
  const { api, issue, rights } = props;
  const mayWaive =
    rights.approve &&
    ["assessing", "investigating"].includes(issue.status) &&
    (issue.investigation?.status ?? "draft") === "draft" &&
    isEmpty(issue.investigation);
  return (
    <Section id="investigation" title="Investigation">
      <Standing {...props} />
      {mayWaive ? <Waive api={api} issue={issue} /> : null}
    </Section>
  );
}
