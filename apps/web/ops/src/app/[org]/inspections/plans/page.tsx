import { randomUUID } from "node:crypto";
import type { PlanPublic, TemplatePublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadPlans, PLAN_CONFLICT, plannedAs } from "@/lib/inspections/setup";
import { DAYS, TIMES_MOST } from "@/lib/inspections/setup-inputs";
import { planWords } from "@/lib/inspections/setup-words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Plans of the rounds" };

const FORM = "bg-card mt-3 space-y-4 rounded-md border p-4";
/** A browser without scripts gets one sentence for both reasons. */
const NOT_MADE =
  "The plan was not made: there is one with this name already, or there are too many plans.";
const PLACES = "plan-places";
/** Empty fields for times: enough for a new plan, and always some to add. */
const TIMES_SHOWN = 4;

function Minutes({
  label,
  least,
  name,
  value,
}: {
  label: string;
  least: number;
  name: string;
  value: number;
}) {
  return (
    <label className="block">
      {label}
      <input
        className={FIELD}
        defaultValue={value}
        max={20_160}
        min={least}
        name={name}
        required
        type="number"
      />
    </label>
  );
}

function When({ plan }: { plan: PlanPublic | undefined }) {
  const times = plan?.times ?? [];
  const shown = Math.min(TIMES_MOST, Math.max(TIMES_SHOWN, times.length + 2));
  return (
    <>
      <label className="block">
        How often
        <select
          className={FIELD}
          defaultValue={plan?.frequency ?? ""}
          name="frequency"
          required
        >
          {plan ? null : <option value="">Choose…</option>}
          <option value="daily">Every day</option>
          <option value="weekly">On days of the week</option>
          <option value="monthly">On one day of the month</option>
        </select>
      </label>
      <fieldset>
        <legend>Days of the week (only for days of the week)</legend>
        <div className="flex flex-wrap gap-x-6">
          {DAYS.map((day, i) => (
            <label className="flex min-h-12 items-center gap-3" key={day}>
              <input
                className="size-5"
                defaultChecked={plan?.weekdays.includes(i)}
                name={`day_${i}`}
                type="checkbox"
              />
              {day}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block">
        Day of the month (only for one day of the month)
        <input
          className={FIELD}
          defaultValue={plan?.month_day ?? ""}
          max={31}
          min={1}
          name="month_day"
          type="number"
        />
        <span className="text-muted-foreground">
          In a shorter month it is the last day.
        </span>
      </label>
      <fieldset>
        <legend>Times, in Grenada time (at least one)</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: shown }, (_, i) => `time_${i}`).map(
            (name, i) => (
              <input
                aria-label={`Time ${i + 1}`}
                className={FIELD}
                defaultValue={times[i] ?? ""}
                key={name}
                name={name}
                required={i === 0}
                type="time"
              />
            )
          )}
        </div>
      </fieldset>
    </>
  );
}

function PlanFields({ plan }: { plan?: PlanPublic }) {
  return (
    <>
      <label className="block">
        Name{plan ? "" : " (optional)"}
        <input
          className={FIELD}
          defaultValue={plan?.name}
          maxLength={120}
          name="name"
          required={plan !== undefined}
        />
        {plan ? null : (
          <span className="text-muted-foreground">
            Left empty, it is the name of the checklist and the place.
          </span>
        )}
      </label>
      <label className="block">
        Place (optional)
        <input
          className={FIELD}
          defaultValue={plan?.location ?? ""}
          list={PLACES}
          maxLength={200}
          name="location"
        />
      </label>
      <When plan={plan} />
      <Minutes
        label="Late when not started after this many minutes"
        least={0}
        name="grace_minutes"
        value={plan?.grace_minutes ?? 60}
      />
      <Minutes
        label="Missed when not started after this many minutes"
        least={1}
        name="close_minutes"
        value={plan?.close_minutes ?? 240}
      />
    </>
  );
}

function Pause({ api, plan }: { api: string; plan: PlanPublic }) {
  return (
    <KeptForm
      action={`${api}/${encodeURIComponent(plan.id)}/${plan.active ? "pause" : "resume"}`}
      once={randomUUID()}
    >
      <button className={LINK} type="submit">
        {plan.active ? "Pause" : "Go on again"}
        <span className="sr-only">: {plan.name}</span>
      </button>
    </KeptForm>
  );
}

function Whose({ me, plan }: { me: string; plan: PlanPublic }) {
  if (plan.assignee_user_id === null) return null;
  return (
    <p>
      {plan.assignee_user_id === me
        ? "Given to you."
        : "Given to one person. The rounds of today show the name."}
    </p>
  );
}

function Plan({
  api,
  checklist,
  me,
  may,
  plan,
}: {
  api: string;
  checklist: TemplatePublic | undefined;
  me: string;
  may: boolean;
  plan: PlanPublic;
}) {
  return (
    <li className="space-y-3 py-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold break-words">{plan.name}</h2>
        {plan.active ? null : (
          <p className="font-medium">Paused. It asks for no rounds.</p>
        )}
        <p>{planWords(plan)}</p>
        <p className="text-muted-foreground break-words">
          {[checklist?.name, plan.location].filter(Boolean).join(", ")}
        </p>
        <p className="text-muted-foreground">
          Late after {plan.grace_minutes} minutes, missed after{" "}
          {plan.close_minutes}.
        </p>
        <Whose me={me} plan={plan} />
      </div>
      {may ? (
        <>
          <Pause api={api} plan={plan} />
          <details>
            <summary className={`${LINK} cursor-pointer`}>
              Change<span className="sr-only">: {plan.name}</span>
            </summary>
            <KeptForm
              action={`${api}/${encodeURIComponent(plan.id)}/change`}
              className={FORM}
              once={randomUUID()}
            >
              <input name="seen" type="hidden" value={plannedAs(plan)} />
              <p className="text-muted-foreground">
                Rounds that were due before now stay as they are.
              </p>
              <PlanFields plan={plan} />
              <button className={BUTTON} type="submit">
                Save the plan
              </button>
            </KeptForm>
          </details>
        </>
      ) : null}
    </li>
  );
}

function NewPlan({
  api,
  checklists,
  org,
}: {
  api: string;
  checklists: TemplatePublic[];
  org: string;
}) {
  const ready = checklists.filter((c) => c.published_version !== null);
  return (
    <section aria-labelledby="new">
      <h2 className="text-lg font-semibold" id="new">
        Plan a round
      </h2>
      {ready.length === 0 ? (
        <p>
          A plan needs a published checklist.{" "}
          <a
            className="inline-flex min-h-12 items-center underline underline-offset-2"
            href={`/${encodeURIComponent(org)}/inspections/checklists`}
          >
            Go to the checklists
          </a>
        </p>
      ) : (
        <KeptForm action={api} className={FORM} once={randomUUID()}>
          <label className="block">
            Checklist
            <select className={FIELD} name="template_id" required>
              {ready.length > 1 ? <option value="">Choose…</option> : null}
              {ready.map((checklist) => (
                <option key={checklist.id} value={checklist.id}>
                  {checklist.name}
                </option>
              ))}
            </select>
          </label>
          <PlanFields />
          <p className="text-muted-foreground">
            The round is for whoever is on duty.
          </p>
          <button className={BUTTON} type="submit">
            Make the plan
          </button>
        </KeptForm>
      )}
    </section>
  );
}

export default async function PlansPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/inspections`;
  const api = `/api/org${base}/plans`;
  return (
    <ReportFrame
      load={(token) => loadPlans(token, org)}
      org={org}
      part="Inspections"
      path={`/${org}/inspections/plans`}
      title="plans of the rounds"
      what="The plans"
      words={{
        "plan-change": { conflict: PLAN_CONFLICT },
        "plan-new": { conflict: NOT_MADE },
      }}
    >
      {({ checklists, may, places, plans }) => {
        const byId = new Map(checklists.map((c) => [c.id, c]));
        return (
          <>
            <a className={LINK} href={base}>
              All inspections
            </a>
            <h1 className="text-2xl font-semibold">Plans of the rounds</h1>
            {plans.length === 0 ? <p>No round is planned yet.</p> : null}
            <ul className="divide-y">
              {plans.map((plan) => (
                <Plan
                  api={api}
                  checklist={byId.get(plan.template_id)}
                  key={plan.id}
                  may={may.plan}
                  me={may.id}
                  plan={plan}
                />
              ))}
            </ul>
            <datalist id={PLACES}>
              {places.map((place) => (
                <option key={place} value={place} />
              ))}
            </datalist>
            {may.plan ? (
              <NewPlan api={api} checklists={checklists} org={org} />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
