import { randomUUID } from "node:crypto";
import type { Section, TemplateDetail } from "@barrelsgd/api-client";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { print, unfinished } from "@/lib/inspections/drafts";
import {
  CHECKLIST_CONFLICT,
  describedAs,
  loadChecklist,
  sectionsOf,
} from "@/lib/inspections/setup";
import {
  descriptionOf,
  isDrafted,
  pointWords,
} from "@/lib/inspections/setup-words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Checklist" };

const FORM = "bg-card mt-3 space-y-4 rounded-md border p-4";

interface Way {
  /** Where the forms go. */
  api: string;
  /** This page. */
  base: string;
}

function Move({
  api,
  item,
  name,
  past,
  to,
  what,
}: {
  api: string;
  item: string;
  name: string;
  past: string;
  to: "down" | "up";
  what: "part" | "point";
}) {
  const Icon = to === "up" ? ArrowUp : ArrowDown;
  return (
    <KeptForm action={`${api}/move`} once={randomUUID()}>
      <input name="key" type="hidden" value={item} />
      <input name="past" type="hidden" value={past} />
      <input name="to" type="hidden" value={to} />
      <input name="what" type="hidden" value={what} />
      <button className={LINK} type="submit">
        <Icon aria-hidden="true" className="size-4" />
        <span className="sr-only">
          Move {to}: {name}
        </span>
      </button>
    </KeptForm>
  );
}

/** Up and down, where there is somewhere to go. */
function Moves({
  api,
  at,
  keys,
  name,
  what,
}: {
  api: string;
  at: number;
  /** All of the list, in the order shown. */
  keys: string[];
  name: string;
  what: "part" | "point";
}) {
  const [before, item, after] = [keys[at - 1], keys[at], keys[at + 1]];
  if (!item) return null;
  const shared = { api, item, name, what };
  return (
    <div className="flex gap-2">
      {before ? <Move {...shared} past={before} to="up" /> : null}
      {after ? <Move {...shared} past={after} to="down" /> : null}
    </div>
  );
}

function Part({
  api,
  at,
  base,
  keys,
  may,
  section,
}: Way & { at: number; keys: string[]; may: boolean; section: Section }) {
  const { criteria, key, title } = section;
  return (
    <section aria-labelledby={`part-${key}`} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          className="scroll-mt-20 text-lg font-semibold break-words"
          id={`part-${key}`}
        >
          {title}
        </h2>
        {may ? (
          <Moves api={api} at={at} keys={keys} name={title} what="part" />
        ) : null}
      </div>
      {may ? (
        <details>
          <summary className="inline-flex min-h-12 cursor-pointer items-center underline underline-offset-2">
            Rename this part
          </summary>
          <KeptForm
            action={`${api}/part`}
            className={FORM}
            comesBack
            once={randomUUID()}
          >
            <input name="key" type="hidden" value={key} />
            <input name="seen" type="hidden" value={print(title)} />
            <label className="block">
              Name of the part
              <input
                className={FIELD}
                defaultValue={title}
                maxLength={200}
                name="title"
                required
              />
            </label>
            <button className={BUTTON} type="submit">
              Save the name
            </button>
          </KeptForm>
        </details>
      ) : null}
      <ol className="divide-y">
        {criteria.map((point, i) => (
          <li
            className="flex scroll-mt-20 flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4"
            id={`point-${point.key}`}
            key={point.key}
          >
            <div className="min-w-0 space-y-1">
              <p className="font-medium break-words">{point.label}</p>
              <p className="text-muted-foreground break-words">
                {pointWords(point)}
              </p>
            </div>
            {may ? (
              <div className="flex flex-wrap gap-2">
                <a
                  className={LINK}
                  href={`${base}/points/${encodeURIComponent(point.key)}`}
                >
                  Change <span className="sr-only">{point.label}</span>
                </a>
                <Moves
                  api={api}
                  at={i}
                  keys={criteria.map((one) => one.key)}
                  name={point.label}
                  what="point"
                />
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function Describe({
  api,
  checklist,
}: {
  api: string;
  checklist: TemplateDetail;
}) {
  return (
    <details>
      <summary className={`${LINK} cursor-pointer`}>
        Change the name or description
      </summary>
      <KeptForm
        action={`${api}/describe`}
        className={FORM}
        comesBack
        once={randomUUID()}
      >
        <input name="seen" type="hidden" value={describedAs(checklist)} />
        <p className="text-muted-foreground">
          The new name shows at once everywhere: on the rounds that are planned,
          and also on inspections that are finished and signed.
          {checklist.published && !checklist.draft
            ? " Saving also starts the next version, which somebody has to publish."
            : ""}
        </p>
        <label className="block">
          Name
          <input
            className={FIELD}
            defaultValue={checklist.name}
            maxLength={120}
            name="name"
            required
          />
        </label>
        <label className="block">
          Description (optional)
          <textarea
            className={FIELD}
            defaultValue={descriptionOf(checklist)}
            maxLength={4000}
            name="description"
            rows={4}
          />
        </label>
        <button className={BUTTON} type="submit">
          Save
        </button>
      </KeptForm>
    </details>
  );
}

/** Publishing, or what stands in its way. */
function Publish({
  api,
  base,
  checklist: { draft, published },
  may,
}: Way & { checklist: TemplateDetail; may: boolean }) {
  if (!draft) return null;
  const lacking = unfinished(draft.sections);
  return (
    <section aria-labelledby="publish" className="space-y-3">
      <h2 className="text-lg font-semibold" id="publish">
        {published ? "Put the new version in use" : "Put it in use"}
      </h2>
      {lacking.length > 0 ? (
        <>
          <p>Say first how serious a fault is at these points:</p>
          <ul className="space-y-2">
            {lacking.map((point) => (
              <li key={point.key}>
                <a
                  className="inline-flex min-h-12 items-center underline underline-offset-2"
                  href={`${base}/points/${encodeURIComponent(point.key)}`}
                >
                  {point.label}
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {lacking.length === 0 && !may ? (
        <p>Somebody who may publish checklists puts it in use.</p>
      ) : null}
      {lacking.length === 0 && may ? (
        <KeptForm
          action={`${api}/publish`}
          className={FORM}
          once={randomUUID()}
        >
          <input name="version" type="hidden" value={draft.version} />
          <input name="revision" type="hidden" value={draft.revision} />
          <p>
            New rounds use this version. Rounds that are under way keep the one
            they started with. A published version cannot be changed, only
            replaced by the next one.
          </p>
          <label className="flex min-h-12 items-center gap-3">
            <input
              className="size-5"
              data-no-draft=""
              name="approved"
              required
              type="checkbox"
            />
            The airport checked every point and approves this checklist
          </label>
          <button className={BUTTON} type="submit">
            Publish version {draft.version}
          </button>
        </KeptForm>
      ) : null}
    </section>
  );
}

function standing({ draft, published }: TemplateDetail): string {
  if (!published) return "Draft. No round can use it yet.";
  return draft
    ? `Version ${published.version} is in use. Below is version ${draft.version}, which is being prepared.`
    : `Version ${published.version} is in use. A change starts the next version.`;
}

export default async function ChecklistPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const all = `/${encodeURIComponent(org)}/inspections/checklists`;
  const base = `${all}/${encodeURIComponent(id)}`;
  const api = `/api/org${base}`;
  const conflict = { conflict: CHECKLIST_CONFLICT };
  return (
    <ReportFrame
      load={(token) => loadChecklist(token, org, id)}
      org={org}
      part="Inspections"
      path={`/${org}/inspections/checklists/${id}`}
      title="checklist"
      what="The checklist"
      words={{
        "checklist-describe": conflict,
        "checklist-move": conflict,
        "checklist-part": conflict,
        "checklist-point": conflict,
        "checklist-publish": conflict,
        "checklist-remove": conflict,
      }}
    >
      {({ checklist, may }) => {
        const sections = sectionsOf(checklist);
        return (
          <>
            <a className={LINK} href={all}>
              All checklists
            </a>
            <header className="space-y-2">
              <h1 className="text-2xl font-semibold break-words">
                {checklist.name}
              </h1>
              <p>{standing(checklist)}</p>
              <p className="text-muted-foreground break-words whitespace-pre-wrap">
                {descriptionOf(checklist)}
              </p>
              {isDrafted(checklist) ? (
                <p className="font-medium">
                  This draft was not compared with ICAO Doc 9137. The airport
                  must do that before it approves the checklist. How serious
                  each fault is, is only a suggestion: the airport decides every
                  level.
                </p>
              ) : null}
            </header>
            {may.write ? <Describe api={api} checklist={checklist} /> : null}
            {sections.map((section, i) => (
              <Part
                api={api}
                at={i}
                base={base}
                key={section.key}
                keys={sections.map((one) => one.key)}
                may={may.write}
                section={section}
              />
            ))}
            {may.write ? (
              <a className={LINK} href={`${base}/points`}>
                Add a point
              </a>
            ) : null}
            {may.write || may.publish ? (
              <Publish
                api={api}
                base={base}
                checklist={checklist}
                may={may.publish}
              />
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
