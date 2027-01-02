import type { CorrectionPublic, Criterion } from "@barrelsgd/api-client";
import { BUTTON, FIELD } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import { when } from "@/lib/report-format";

const CORRECTIONS = "corrections";

/** Beside an answer that was corrected: the answer itself never changes. */
export function CorrectedNote({ shown }: Readonly<{ shown: boolean }>) {
  return shown ? (
    <p>
      <a
        className="inline-flex min-h-11 items-center underline underline-offset-2"
        href={`#${CORRECTIONS}`}
      >
        There is a correction to this point
      </a>
    </p>
  ) : null;
}

function AddCorrection({
  action,
  criteria,
  once,
}: Readonly<{ action: string; criteria: Criterion[]; once: string }>) {
  return (
    <details>
      <summary className="inline-flex min-h-12 cursor-pointer items-center underline underline-offset-2">
        Add a correction
      </summary>
      <KeptForm
        action={action}
        className="bg-card space-y-4 rounded-md border p-4"
        comesBack
        once={once}
      >
        <p>
          The answers and the result stay as they were signed. The correction
          stands beside them with your name and the time, and nobody can change
          it. It does not report a new fault.
        </p>
        <label className="block">
          Which point (optional)
          <select className={FIELD} name="criterion">
            <option value="">The whole inspection</option>
            {criteria.map(({ key, label }) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          What was wrong, and what is right?
          <textarea
            className={FIELD}
            maxLength={2000}
            name="text"
            required
            rows={3}
          />
        </label>
        <button className={BUTTON} type="submit">
          Save the correction
        </button>
      </KeptForm>
    </details>
  );
}

/** What was put right after the signature, and the form for one more. */
export function Corrections({
  action,
  corrections,
  criteria,
  may,
  once,
}: Readonly<{
  /** `/api/org/<org>/inspections/<id>/correction`. */
  action: string;
  corrections: CorrectionPublic[];
  criteria: Criterion[];
  may: boolean;
  once: string;
}>) {
  if (corrections.length === 0 && !may) return null;
  const labels = new Map(criteria.map(({ key, label }) => [key, label]));
  return (
    <section
      aria-labelledby={`${CORRECTIONS}-title`}
      className="scroll-mt-20"
      id={CORRECTIONS}
    >
      <h2 className="text-lg font-semibold" id={`${CORRECTIONS}-title`}>
        Corrections
      </h2>
      {corrections.length === 0 ? <p>There are none.</p> : null}
      <ul className="divide-y">
        {corrections.map((correction) => (
          <li className="space-y-1 py-3" key={correction.id}>
            <p className="text-muted-foreground">
              {when(correction.created_at)}
              {correction.created_by_name
                ? `, ${correction.created_by_name}`
                : ""}
            </p>
            <p className="font-medium break-words">
              {correction.criterion_key
                ? (labels.get(correction.criterion_key) ?? "One point")
                : "The whole inspection"}
            </p>
            {/* FastAPI sends no words to somebody who may not read them. */}
            <p className="break-words whitespace-pre-wrap">
              {correction.text || "Your role may not read the words."}
            </p>
          </li>
        ))}
      </ul>
      {may ? (
        <AddCorrection action={action} criteria={criteria} once={once} />
      ) : null}
    </section>
  );
}
