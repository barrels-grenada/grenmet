import { randomUUID } from "node:crypto";
import type { Answer, CheckPublic, Point } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadCheckForm } from "@/lib/fleet/data";
import { ANSWER_FIELD, LABEL_FIELD, REMARK_FIELD } from "@/lib/fleet/inputs";
import { ANSWER_WORDS } from "@/lib/fleet/words";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

// No name of a vehicle in the browser's title.
export const metadata: Metadata = { title: "Vehicle check" };

const LONGEST = 2000;

function Choice({ answer, name }: { answer: Answer["answer"]; name: string }) {
  return (
    <label className="has-checked:border-primary flex min-h-12 cursor-pointer items-center gap-3 rounded-md border px-4 has-checked:font-semibold">
      <input
        className="size-5"
        name={name}
        required
        type="radio"
        value={answer}
      />
      {ANSWER_WORDS[answer]}
    </label>
  );
}

/** One point. Nothing is chosen beforehand; the last answer stands beside it. */
function PointField({ last, point }: { last?: CheckPublic; point: Point }) {
  const before = last?.answers.find((answer) => answer.key === point.key);
  const name = `${ANSWER_FIELD}${point.key}`;
  return (
    <li className="py-4">
      <fieldset className="group space-y-3">
        <legend className="max-w-full font-medium">{point.label}</legend>
        <input
          name={`${LABEL_FIELD}${point.key}`}
          type="hidden"
          value={point.label}
        />
        {point.safety ? (
          <p className="text-muted-foreground">
            A fault here stops the vehicle at once.
          </p>
        ) : null}
        {last && before?.answer === "fault" ? (
          <p className="border-l-2 pl-3 break-words">
            Fault at the check of {when(last.effective_at)}: {before.remark}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Choice answer="ok" name={name} />
          <Choice answer="fault" name={name} />
          {point.may_not_apply ? (
            <Choice answer="not_applicable" name={name} />
          ) : null}
        </div>
        {/* Opens with a fault; a browser without :has always shows it. */}
        <label className="block supports-[selector(:has(*))]:not-group-has-[input:not([value=ok]):checked]:hidden">
          What is wrong, or why it does not apply
          <textarea
            className={FIELD}
            maxLength={LONGEST}
            name={`${REMARK_FIELD}${point.key}`}
            rows={2}
          />
        </label>
      </fieldset>
    </li>
  );
}

function Odometer({ checks }: { checks: CheckPublic[] }) {
  const last = checks.find((check) => check.odometer_km !== null);
  return (
    <div className="space-y-3">
      <label className="block">
        Odometer in km (optional)
        <input
          className={FIELD}
          inputMode="numeric"
          maxLength={9}
          name="odometer_km"
        />
      </label>
      {last ? (
        <p className="text-muted-foreground">
          At the check of {when(last.effective_at)} it showed {last.odometer_km}{" "}
          km.
        </p>
      ) : null}
      <label className="flex min-h-12 items-center gap-3">
        <input
          className="size-5"
          data-no-draft=""
          name="odometer_corrected"
          type="checkbox"
        />
        It shows less than at an earlier check, and I read it again
      </label>
    </div>
  );
}

export default async function VehicleCheckPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const page = `/${encodeURIComponent(org)}/vehicles/${encodeURIComponent(id)}`;
  return (
    <ReportFrame
      load={(token) => loadCheckForm(token, org, id)}
      org={org}
      part="Keys and vehicles"
      path={`/${org}/vehicles/${id}/check`}
      title="vehicle check"
      what="The check"
    >
      {({ can, checks, list, vehicle }) => (
        <>
          <a className={LINK} href={page}>
            Back to the vehicle
          </a>
          <header>
            <h1 className="text-2xl font-semibold break-words">
              Check {vehicle.number}
            </h1>
            <p className="break-words">
              {vehicle.name}, {vehicle.home_place}
            </p>
          </header>
          {can.has("fleet.vehicles.check") && vehicle.status !== "retired" ? (
            <KeptForm
              action={`/api/org/${encodeURIComponent(org)}/vehicles/${encodeURIComponent(id)}/check`}
              className="space-y-4"
              comesBack
              once={randomUUID()}
            >
              <input name="list_version" type="hidden" value={list.version} />
              <input
                name="release_id"
                type="hidden"
                value={vehicle.release_id ?? ""}
              />
              <p>Walk around the vehicle and answer every point.</p>
              <ol className="divide-y">
                {list.points.map((point) => (
                  <PointField key={point.key} last={checks[0]} point={point} />
                ))}
              </ol>
              {vehicle.kind === "trailer" ? null : <Odometer checks={checks} />}
              <label className="block">
                Note (optional)
                <textarea
                  className={FIELD}
                  maxLength={LONGEST}
                  name="note"
                  rows={2}
                />
              </label>
              <button className={BUTTON} type="submit">
                Save the check
              </button>
            </KeptForm>
          ) : (
            <p>
              {vehicle.status === "retired"
                ? "This vehicle is retired."
                : "Checking vehicles is not part of your role. Ask an administrator."}
            </p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
