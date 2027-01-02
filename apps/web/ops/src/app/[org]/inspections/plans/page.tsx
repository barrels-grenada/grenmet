import { randomUUID } from "node:crypto";
import type {
  PlanAssignee,
  PlanPublic,
  TemplatePublic,
} from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { FIELDS } from "@/components/controls";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadPlans, PLAN_CONFLICT } from "@/lib/inspections/setup";
import { DAYS, TIMES_MOST } from "@/lib/inspections/setup-inputs";
import { planWords } from "@/lib/inspections/setup-words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Plans of the rounds" };

const FORM = "@container bg-card mt-3 space-y-4 rounded-md border p-4";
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

function HowOften({ plan }: { plan: PlanPublic | undefined }) {
  return (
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
  );
}

function When({ plan }: { plan: PlanPublic | undefined }) {
  const times = plan?.times ?? [];
  const shown = Math.min(TIMES_MOST, Math.max(TIMES_SHOWN, times.length + 2));
  return (
    <>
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

const ROLES = { inspector: "inspector", supervisor: "supervisor" } as const;

const personWords = ({ name, role }: PlanAssignee) =>
  `${name ?? "A member without a name"} (${ROLES[role]})`;

function WhoDoesIt({
  people,
  plan,
}: {
  people: PlanAssignee[] | null;
  plan: PlanPublic | undefined;
}) {
  if (people === null) {
    return (
      <p className="text-muted-foreground">
        The list of people could not be read, so{" "}
        {plan
          ? "who does the round stays as it is."
          : "the round is for whoever is on duty."}
      </p>
    );
  }
  const now = plan?.assignee_user_id ?? "";
  const listed = !now || people.some((person) => person.user_id === now);
  return (
    <label className="block">
      Who does it
      <select className={FIELD} defaultValue={now} name="assignee">
        <option value="">Whoever is on duty</option>
        {listed ? null : (
          <option value={now}>
            The person named now, no longer on the list
          </option>
        )}
        {people.map((person) => (
          <option key={person.user_id} value={person.user_id}>
            {personWords(person)}
          </option>
        ))}
      </select>
    </label>
  );
}

function PlanFields({
  people,
  plan,
}: {
  people: PlanAssignee[] | null;
  plan?: PlanPublic;
}) {
  return (
    <>
      <div className={FIELDS}>
        {" "}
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
        <WhoDoesIt people={people} plan={plan} />
        <HowOften plan={plan} />
      </div>{" "}
      <When plan={plan} />
      <div className={FIELDS}>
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
      </div>
    </>
  );
}

function Pause({ api, plan }: { api: string; plan: PlanPublic }) {
  return (
    <KeptForm
      action={`${api}/${encodeURIComponent(plan.id)}/${plan.active ? "pause" : "resume"}`}
      once={randomUUID()}
    >
      <input name="seen" type="hidden" value={plan.state_key} />
      <button className={LINK} type="submit">
        {plan.active ? "Pause" : "Go on again"}{" "}
        <span className="sr-only">{plan.name}</span>
      </button>
    </KeptForm>
  );
}

function Whose({
  me,
  people,
  plan,
}: {
  me: string;
  people: PlanAssignee[] | null;
  plan: PlanPublic;
}) {
  if (plan.assignee_user_id === null) return <p>For whoever is on duty.</p>;
  if (plan.assignee_user_id === me) return <p>For you.</p>;
  const name = people?.find((p) => p.user_id === plan.assignee_user_id)?.name;
  return <p>For {name ?? "one person. The rounds of today show the name"}.</p>;
}

function Plan({
  api,
  checklist,
  me,
  may,
  people,
  plan,
}: {
  api: string;
  checklist: TemplatePublic | undefined;
  me: string;
  may: boolean;
  people: PlanAssignee[] | null;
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
        <Whose me={me} people={people} plan={plan} />
      </div>
      {may ? (
        <div className="flex flex-wrap gap-2">
          <Pause api={api} plan={plan} />
          <details className="open:w-full">
            <summary className={`${LINK} cursor-pointer`}>
              Change <span className="sr-only">{plan.name}</span>
            </summary>
            <KeptForm
              action={`${api}/${encodeURIComponent(plan.id)}/change`}
              className={FORM}
              comesBack
              once={randomUUID()}
            >
              <input name="seen" type="hidden" value={plan.state_key} />
              <p className="text-muted-foreground">
                Rounds that were due before now stay as they are.
              </p>
              <PlanFields people={people} plan={plan} />
              <button className={BUTTON} type="submit">
                Save the plan
              </button>
            </KeptForm>
          </details>
        </div>
      ) : null}
    </li>
  );
}

function NewPlan({
  api,
  checklists,
  org,
  people,
}: {
  api: string;
  checklists: TemplatePublic[];
  org: string;
  people: PlanAssignee[] | null;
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
        <KeptForm action={api} className={FORM} comesBack once={randomUUID()}>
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
          <PlanFields people={people} />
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
      {({ checklists, may, people, places, plans }) => {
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
                  people={people}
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
              <NewPlan
                api={api}
                checklists={checklists}
                org={org}
                people={people}
              />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
