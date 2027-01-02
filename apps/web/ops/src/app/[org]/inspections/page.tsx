import { randomUUID } from "node:crypto";
import type {
  AdHocInspection,
  Occurrence,
  OccurrenceState,
  TemplatePublic,
} from "@barrelsgd/api-client";
import type { LucideIcon } from "lucide-react";
import {
  CircleCheck,
  CircleDot,
  CirclePlay,
  CircleX,
  Clock,
  TriangleAlert,
} from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { loadToday, START_CONFLICT } from "@/lib/inspections/data";
import { STATE_WORDS } from "@/lib/inspections/words";
import { clock, longDay, when } from "@/lib/report-format";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Inspections" };

/** An API from before this field does not send it. */
type DueRound = Omit<Occurrence, "earliest_start_at"> & {
  earliest_start_at?: string | undefined;
};

const ICONS: Record<OccurrenceState, LucideIcon> = {
  done: CircleCheck,
  due: CirclePlay,
  late: TriangleAlert,
  missed: CircleX,
  under_way: CircleDot,
  upcoming: Clock,
};

/** The parts of the page: what needs somebody stands first. */
const PARTS: { states: OccurrenceState[]; title: string }[] = [
  { states: ["under_way", "late", "due"], title: "To do now" },
  { states: ["upcoming"], title: "Later today" },
  { states: ["missed"], title: "Missed" },
  { states: ["done"], title: "Done" },
];

function State({ late, state }: { late?: boolean; state: OccurrenceState }) {
  const Icon = ICONS[state];
  return (
    <span className="inline-flex items-center gap-1.5 font-medium">
      <Icon aria-hidden="true" className="size-4" />
      {STATE_WORDS[state]}
      {late ? ", late" : ""}
    </span>
  );
}

function See({
  base,
  id,
  name,
  state,
}: {
  base: string;
  id: string;
  name: string;
  state: OccurrenceState;
}) {
  const goOn = state === "under_way";
  return (
    <a
      className={goOn ? BUTTON : LINK}
      href={`${base}/inspections/${encodeURIComponent(id)}`}
    >
      {goOn ? "Go on" : "Read"} <span className="sr-only">{name}</span>
    </a>
  );
}

function Whose({ mine, name }: { mine: boolean; name?: string | null }) {
  if (mine) return <strong>Yours</strong>;
  return name ? <span>For {name}</span> : null;
}

function Start({
  api,
  round,
  template,
}: {
  api: string;
  round: DueRound;
  template: TemplatePublic | undefined;
}) {
  if (
    round.earliest_start_at &&
    Date.now() < Date.parse(round.earliest_start_at)
  ) {
    return null;
  }
  if (!template?.published_version) {
    return <p>Its checklist is not published yet.</p>;
  }
  const quiet = round.state === "upcoming" || round.state === "missed";
  return (
    <KeptForm action={api} once={randomUUID()}>
      <input
        name="template"
        type="hidden"
        value={`${template.id}.${template.published_version}`}
      />
      <input name="plan_id" type="hidden" value={round.plan_id} />
      <input name="due_at" type="hidden" value={round.due_at} />
      <button className={quiet ? LINK : BUTTON} type="submit">
        {quiet ? "Start anyway" : "Start"}{" "}
        <span className="sr-only">
          {round.name}, {clock(round.due_at)}
        </span>
      </button>
    </KeptForm>
  );
}

function Round({
  api,
  base,
  may,
  mine,
  round,
  template,
}: {
  api: string;
  base: string;
  may: boolean;
  mine: boolean;
  round: DueRound;
  template: TemplatePublic | undefined;
}) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <State late={round.overdue} state={round.state} />
          <span>{when(round.due_at)}</span>
          <Whose mine={mine} name={round.assignee_name} />
        </p>
        <p className="text-lg font-semibold break-words">{round.name}</p>
        {round.location ? (
          <p className="text-muted-foreground break-words">{round.location}</p>
        ) : null}
        {round.missed && round.state !== "missed" ? (
          <p className="text-muted-foreground">Started after its time.</p>
        ) : null}
      </div>
      {round.inspection_id ? (
        <See
          base={base}
          id={round.inspection_id}
          name={round.name}
          state={round.state}
        />
      ) : null}
      {may && !round.inspection_id ? (
        <Start api={api} round={round} template={template} />
      ) : null}
    </li>
  );
}

function Unplanned({
  base,
  rounds,
}: {
  base: string;
  rounds: AdHocInspection[];
}) {
  if (rounds.length === 0) return null;
  return (
    <section aria-labelledby="unplanned">
      <h2 className="text-lg font-semibold" id="unplanned">
        Not planned
      </h2>
      <ul className="divide-y">
        {rounds.map((round) => {
          const name = round.template_name;
          return (
            <li
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
              key={round.inspection_id}
            >
              <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <State state={round.state} />
                  <span>
                    Started {when(round.started_at)}
                    {round.started_by_name
                      ? ` by ${round.started_by_name}`
                      : ""}
                  </span>
                </p>
                <p className="text-lg font-semibold break-words">{name}</p>
                {round.location ? (
                  <p className="text-muted-foreground break-words">
                    {round.location}
                  </p>
                ) : null}
              </div>
              <See
                base={base}
                id={round.inspection_id}
                name={name}
                state={round.state}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StartUnplanned({
  api,
  places,
  templates,
}: {
  api: string;
  places: string[];
  templates: TemplatePublic[];
}) {
  const published = templates.filter((t) => t.published_version);
  if (published.length === 0) {
    return (
      <p className="text-muted-foreground">
        No checklist is published yet. A supervisor publishes one first.
      </p>
    );
  }
  return (
    <details>
      <summary className="hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4">
        Start one that is not planned
      </summary>
      <KeptForm
        action={api}
        className="bg-card mt-3 space-y-4 rounded-md border p-4"
        comesBack
        once={randomUUID()}
      >
        <label className="block">
          Checklist
          <select className={FIELD} name="template" required>
            {published.length > 1 ? (
              <option value="">Choose a checklist</option>
            ) : null}
            {published.map((t) => (
              <option key={t.id} value={`${t.id}.${t.published_version}`}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          Place (optional)
          <input
            className={FIELD}
            list="inspection-places"
            maxLength={200}
            name="location"
          />
        </label>
        <datalist id="inspection-places">
          {places.map((place) => (
            <option key={place} value={place} />
          ))}
        </datalist>
        <button className={BUTTON} type="submit">
          Start
        </button>
      </KeptForm>
    </details>
  );
}

/** For the people who set up the rounds; others do not need the way there. */
function SetUp({
  base,
  may,
}: {
  base: string;
  may: { checklists: boolean; plans: boolean };
}) {
  if (!(may.checklists || may.plans)) return null;
  return (
    <nav aria-label="Set up the rounds" className="flex flex-wrap gap-3">
      {may.checklists ? (
        <a className={LINK} href={`${base}/inspections/checklists`}>
          Checklists
        </a>
      ) : null}
      {may.plans ? (
        <a className={LINK} href={`${base}/inspections/plans`}>
          Plans of the rounds
        </a>
      ) : null}
    </nav>
  );
}

export default async function InspectionsPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const path = `/${org}/inspections`;
  const { userId } = await requireSession(path);
  const base = `/${encodeURIComponent(org)}`;
  const api = `/api/org/${encodeURIComponent(org)}/inspections`;
  return (
    <ReportFrame
      load={(token) => loadToday(token, org)}
      org={org}
      part="Inspections"
      path={path}
      title="inspections"
      what="The inspections"
      words={{ "inspection-start": { conflict: START_CONFLICT } }}
    >
      {({ may, places, templates, today }) => {
        const byId = new Map(templates.map((t) => [t.id, t]));
        const rounds = today.occurrences;
        return (
          <>
            <header>
              <h1 className="text-2xl font-semibold">Inspections</h1>
              <p>{longDay(today.day)}</p>
              {may.findings ? (
                <a
                  className={`${LINK} mt-3`}
                  href={`${base}/inspections/findings`}
                >
                  Open findings
                </a>
              ) : null}
            </header>
            {rounds.length === 0 ? <p>Nothing is planned for today.</p> : null}
            {PARTS.map(({ states, title }) => {
              const part = states.flatMap((state) =>
                rounds.filter((r) => r.state === state)
              );
              return part.length === 0 ? null : (
                <section aria-label={title} key={title}>
                  <h2 className="text-lg font-semibold">{title}</h2>
                  <ul className="divide-y">
                    {part.map((round) => (
                      <Round
                        api={api}
                        base={base}
                        key={`${round.plan_id} ${round.due_at}`}
                        may={may.write}
                        mine={round.assignee_user_id === userId}
                        round={round}
                        template={byId.get(round.template_id)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
            <Unplanned base={base} rounds={today.ad_hoc} />
            {may.write ? (
              <StartUnplanned api={api} places={places} templates={templates} />
            ) : null}
            <SetUp base={base} may={may} />
          </>
        );
      }}
    </ReportFrame>
  );
}
