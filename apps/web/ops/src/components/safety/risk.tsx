import { randomUUID } from "node:crypto";
import type {
  CaseDetail,
  CaseRiskAssessmentPublic,
  CaseRiskGridPublic,
} from "@barrelsgd/api-client";
import { Fold, Prose, Section, TextField } from "@/components/safety/parts";
import { RiskPicker } from "@/components/safety/risk-picker";
import {
  BAND_LOOK,
  BandBadge,
  RiskKey,
  RiskTable,
} from "@/components/safety/risk-table";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { seenPrint } from "@/lib/safety/seen";
import type { Who } from "@/lib/safety/words";
import {
  BANDS,
  latestRisk,
  outdated,
  riskLeft,
  when,
} from "@/lib/safety/words";
import type { Rights } from "@/lib/safety/work";

const OUTDATED = {
  again:
    "The risk was assessed again since. The assessment after the measures is older, so assess it once more.",
  reopened:
    "The issue was opened again after the last assessment. Assess the risk after the measures once more before it can close.",
} as const;

const KINDS = {
  initial: "Before the measures",
  residual: "After the measures",
} as const;

function Assessment({
  kind,
  risk,
  who,
}: {
  kind: keyof typeof KINDS;
  risk?: CaseRiskAssessmentPublic;
  who: Who;
}) {
  return (
    <div className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold">{KINDS[kind]}</h3>
      {risk ? (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-2xl font-semibold tabular-nums">
              {risk.index}
            </span>
            <BandBadge band={risk.band} />
          </p>
          <p className="text-sm wrap-anywhere">
            Likelihood {risk.likelihood}, {risk.likelihood_label}. Severity{" "}
            {risk.severity}, {risk.severity_label}.
          </p>
          {risk.rationale ? <Prose>{risk.rationale}</Prose> : null}
          <p className="text-muted-foreground text-sm">
            Assessed by {who(risk.assessed_by, risk.assessed_by_name)},{" "}
            {when(risk.created_at)}
          </p>
          {risk.accepted_at && risk.accepted_by ? (
            <div className="border-border border-l-4 pl-3 text-sm">
              <p>
                <strong>Accepted</strong> by{" "}
                {who(risk.accepted_by, risk.accepted_by_name)},{" "}
                {when(risk.accepted_at)}
              </p>
              {risk.acceptance_note ? (
                <Prose>{risk.acceptance_note}</Prose>
              ) : null}
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground text-sm">Not assessed yet.</p>
      )}
    </div>
  );
}

/** Both assessments on the grid, so the move from before to after can be seen. */
function RiskMap({
  after,
  before,
  grid,
}: {
  after?: string;
  before?: string;
  grid: CaseRiskGridPublic;
}) {
  return (
    <RiskTable
      caption="The risk on the grid, before and after the measures"
      cell={({ band, index }) => {
        const marks = [
          index === before ? "Before" : "",
          index === after ? "After" : "",
        ].filter(Boolean);
        return (
          <div
            className={`flex min-h-9 flex-col items-center justify-center rounded-md border text-xs ${BAND_LOOK[band].surface} ${
              marks.length ? "ring-foreground font-bold ring-2" : ""
            }`}
          >
            {marks.length ? (
              marks.map((m) => <span key={m}>{m}</span>)
            ) : (
              <span aria-hidden="true">{index}</span>
            )}
            <span className="sr-only">
              {index}, {BANDS[band].name}
            </span>
          </div>
        );
      }}
      grid={grid}
    />
  );
}

function Accept({
  api,
  issue,
  me,
  rights,
  risk,
}: {
  api: string;
  issue: CaseDetail;
  me: string;
  rights: Rights;
  risk: CaseRiskAssessmentPublic;
}) {
  if (risk.assessed_by === me) {
    return (
      <p className="max-w-prose text-sm">
        <strong>Waiting for acceptance.</strong> You assessed this risk, so
        somebody else must decide whether to accept it.
      </p>
    );
  }
  if (!rights.accept) {
    return (
      <p className="max-w-prose text-sm">
        <strong>Waiting for acceptance.</strong> Somebody with the right to
        accept risks must decide on the risk that is left.
      </p>
    );
  }
  return (
    <div className="border-warning space-y-3 rounded-md border p-3 sm:p-4">
      <h3 className="font-semibold">Accept the risk that is left?</h3>
      <p className="max-w-prose text-sm">
        The risk after the measures is {risk.index}, tolerable. Accepting it
        means the organisation goes on with this risk, on your decision.
      </p>
      <SafetyForm action={`${api}/accept`} seen={seenPrint(issue, "risk")}>
        <input name="assessment" type="hidden" value={risk.id} />
        <TextField
          id="accept-note"
          label="Why is this risk accepted?"
          max={1000}
          name="note"
          required
          rows={3}
        />
        <SafetySubmit>Accept the risk</SafetySubmit>
      </SafetyForm>
    </div>
  );
}

export function Risk({
  api,
  grid,
  issue,
  me,
  rights,
  who,
}: {
  api: string;
  grid: CaseRiskGridPublic;
  issue: CaseDetail;
  me: string;
  rights: Rights;
  who: Who;
}) {
  const before = latestRisk(issue, "initial");
  const after = latestRisk(issue, "residual");
  const left = riskLeft(issue);
  const old = outdated(issue);
  // The badges keep the level of their day; the grid may have changed since.
  const sameGrid = [before, after].every(
    (a) => !a || grid.cells[a.index] === a.band
  );
  const map = Boolean(before || after) && sameGrid;
  const older = issue.risk_assessments.filter(
    (a) => a.id !== before?.id && a.id !== after?.id
  );
  const locked = issue.status === "closed";
  // Early on only the first question makes sense; later the second is the usual one.
  const usual =
    before && !["reported", "assessing"].includes(issue.status)
      ? "residual"
      : "initial";
  return (
    <Section id="risk" title="Risk">
      <div className={`grid gap-6 ${map ? "lg:grid-cols-[1fr_32rem]" : ""}`}>
        <div
          className={`grid content-start gap-6 sm:grid-cols-2 ${map ? "lg:grid-cols-1" : ""}`}
        >
          <Assessment kind="initial" risk={before} who={who} />
          <Assessment kind="residual" risk={after} who={who} />
        </div>
        {map ? (
          <div>
            <RiskMap after={after?.index} before={before?.index} grid={grid} />
          </div>
        ) : null}
      </div>
      {sameGrid ? null : (
        <p className="max-w-prose text-sm">
          The risk grid has changed since this was assessed. The levels above
          are the ones of that day.
        </p>
      )}
      {!locked && old ? (
        <p className="border-warning max-w-prose border-l-4 pl-3 text-sm">
          {OUTDATED[old]}
        </p>
      ) : null}
      {!locked && left?.band === "tolerable" && !left.accepted_at ? (
        <Accept api={api} issue={issue} me={me} rights={rights} risk={left} />
      ) : null}
      {!locked && left?.band === "intolerable" ? (
        <p className="border-destructive max-w-prose border-l-4 pl-3 text-sm">
          <strong>Nobody can accept this risk.</strong> Lower it with more
          measures and assess it again.
        </p>
      ) : null}
      {locked || !rights.write ? null : (
        <Fold
          open={issue.status === "assessing" && !before}
          title={before ? "Assess the risk again" : "Assess the risk"}
        >
          <SafetyForm
            action={`${api}/risk`}
            comesBack={false}
            once={randomUUID()}
            seen={seenPrint(issue, "risk")}
          >
            <fieldset>
              <legend className="text-sm font-medium">
                Which risk do you rate?
              </legend>
              <div className="flex flex-wrap gap-x-6">
                {(["initial", "residual"] as const).map((kind) => (
                  <label
                    className="flex min-h-11 items-center gap-2 text-sm"
                    key={kind}
                  >
                    <input
                      className="size-5"
                      defaultChecked={kind === usual}
                      name="kind"
                      type="radio"
                      value={kind}
                    />
                    {KINDS[kind]}
                  </label>
                ))}
              </div>
            </fieldset>
            <RiskPicker grid={grid} />
            <TextField
              hint="What the rating is based on, so that somebody else can follow it."
              id="risk-rationale"
              label="Why this square?"
              max={10_000}
              name="rationale"
              rows={3}
            />
            <SafetySubmit>Record the risk</SafetySubmit>
          </SafetyForm>
          <div className="border-border mt-6 border-t pt-4">
            <h3 className="mb-3 font-semibold">What the levels mean</h3>
            <RiskKey grid={grid} />
          </div>
        </Fold>
      )}
      {older.length ? (
        <Fold title={`Earlier assessments (${older.length})`}>
          <ul className="divide-border divide-y text-sm">
            {older.toReversed().map((a) => (
              <li className="space-y-1 py-3 first:pt-0 last:pb-0" key={a.id}>
                <p className="flex flex-wrap items-center gap-2">
                  <strong className="tabular-nums">{a.index}</strong>
                  <BandBadge band={a.band} /> {KINDS[a.kind]}
                </p>
                <p className="text-muted-foreground">
                  {who(a.assessed_by, a.assessed_by_name)}, {when(a.created_at)}
                </p>
                {a.rationale ? <Prose>{a.rationale}</Prose> : null}
              </li>
            ))}
          </ul>
        </Fold>
      ) : null}
    </Section>
  );
}
