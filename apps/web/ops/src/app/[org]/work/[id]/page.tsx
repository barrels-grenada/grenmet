import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { Photos } from "@/components/photo-field";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { GiveForm } from "@/components/work/give-form";
import { OrderLine } from "@/components/work/order-line";
import { OrderPhotos } from "@/components/work/order-photos";
import { StepForm, workAt } from "@/components/work/step-form";
import { WorkSheet } from "@/components/work/work-sheet";
import { shortDay, when } from "@/lib/report-format";
import type { People, WorkMe, WorkOrder } from "@/lib/work/data";
import {
  GIVE_CONFLICT,
  loadOrder,
  TICK_REFUSED,
  WORK_CONFLICT,
} from "@/lib/work/data";
import {
  holder,
  isLocked,
  isOver,
  placeWords,
  stepWords,
} from "@/lib/work/words";

export const dynamic = "force-dynamic";

// No title of the work or name of a person in the browser's title.
export const metadata: Metadata = { title: "Work order" };

interface Part {
  me: WorkMe;
  order: WorkOrder;
  org: string;
}

function Begin({ me, order, org }: Part) {
  const { status } = order;
  const words = status === "assigned" ? "Start the work" : "Go on";
  const other = order.assigned_to !== null && order.assigned_to !== me.id;
  return (
    <>
      {status === "waiting" ? (
        <p className="break-words">
          Waits for: {order.waiting_reason}
          {order.waiting_until
            ? `, until ${shortDay(order.waiting_until)}`
            : ""}
        </p>
      ) : null}
      {other ? <p>{holder(order, me.id)}.</p> : null}
      {order.team ? (
        <p className="break-words">
          For the team {order.team}, so nobody takes it alone. The history shows
          who started it.
        </p>
      ) : null}
      {me.start && !other ? (
        <StepForm order={order} org={org} step="start" words={words} />
      ) : null}
    </>
  );
}

/** Finished work is closed by somebody who did not do it. */
function CheckWork({ me, order, org }: Part) {
  const own = order.completed_by === me.id;
  return (
    <>
      <p>
        Finished by {own ? "you" : (order.completed_by_name ?? "somebody")}
        {order.completed_at ? `, ${when(order.completed_at)}` : ""}.
        {own || !me.close ? " Somebody else checks it and closes it." : ""}
      </p>
      {me.close && !own ? (
        <>
          <p>
            Look at the work first. After you close it, nothing can be added.
          </p>
          <StepForm
            order={order}
            org={org}
            step="close"
            words="I checked it, close it"
          />
          <details>
            <summary className={`${LINK} cursor-pointer`}>
              It is not right yet
            </summary>
            <StepForm
              className="bg-card mt-3 space-y-4 rounded-md border p-4"
              order={order}
              org={org}
              step="return"
              words="Send it back to work"
            >
              <label className="block">
                What is not right?
                <textarea
                  className={FIELD}
                  maxLength={500}
                  name="reason"
                  required
                  rows={2}
                />
              </label>
            </StepForm>
          </details>
        </>
      ) : null}
    </>
  );
}

function NextStep({ me, order, org }: Part) {
  const { status } = order;
  if (status === "open") {
    return me.start && !order.team ? (
      <StepForm order={order} org={org} step="take" words="Take it" />
    ) : (
      <p>
        Nobody has it yet.
        {me.assign ? "" : " A supervisor gives it to somebody."}
      </p>
    );
  }
  if (status === "assigned" || status === "waiting") {
    return <Begin me={me} order={order} org={org} />;
  }
  if (status === "done") return <CheckWork me={me} order={order} org={org} />;
  return order.cancel_reason ? (
    <p className="break-words">Cancelled: {order.cancel_reason}</p>
  ) : null;
}

function Pause({ order, org }: Omit<Part, "me">) {
  return (
    <details>
      <summary className={`${LINK} cursor-pointer`}>
        The work has to wait
      </summary>
      <StepForm
        className="bg-card mt-3 space-y-4 rounded-md border p-4"
        order={order}
        org={org}
        step="pause"
        words="Pause the work"
      >
        <label className="block">
          What does it wait for?
          <input className={FIELD} maxLength={500} name="reason" required />
        </label>
        <label className="block">
          Until which day (optional)
          <input className={FIELD} name="waiting_until" type="date" />
        </label>
      </StepForm>
    </details>
  );
}

function AddNote({ order, org }: Omit<Part, "me">) {
  return (
    <KeptForm
      action={`${workAt(org, order.id)}/note`}
      className="space-y-3"
      comesBack
      once={randomUUID()}
    >
      <label className="block">
        Add a note
        <textarea
          className={FIELD}
          maxLength={5000}
          name="text"
          required
          rows={2}
        />
      </label>
      <button className={BUTTON} type="submit">
        Save the note
      </button>
    </KeptForm>
  );
}

function Lines({ order, org }: Omit<Part, "me">) {
  return (
    <ul className="divide-y">
      {order.lines.map((line) => (
        <li className="space-y-1 py-3" key={line.id}>
          <p className="text-muted-foreground">
            {when(line.created_at)}, {line.author_name ?? "from the system"}
            {line.returned ? ", sent back to work" : ""}
          </p>
          {line.hidden_at ? <p>Hidden by a supervisor.</p> : null}
          {line.text ? (
            <p className="break-words whitespace-pre-wrap">{line.text}</p>
          ) : null}
          {line.minutes ? <p>{line.minutes} minutes of work</p> : null}
          {line.part ? (
            <p>
              Part: {line.part}, {line.quantity}
            </p>
          ) : null}
          {line.photo_missing ? <p>A photo could not be copied.</p> : null}
          <Photos
            about={`Work order ${order.number}`}
            address={`/api/photos/${encodeURIComponent(org)}`}
            ids={line.file_id ? [line.file_id] : []}
          />
        </li>
      ))}
    </ul>
  );
}

function History({ order }: { order: WorkOrder }) {
  return (
    <details>
      <summary className="inline-flex min-h-12 cursor-pointer items-center underline underline-offset-2">
        What happened so far
      </summary>
      <ol className="divide-y">
        {order.history.map((event) => (
          <li className="py-2" key={`${event.recorded_at} ${event.what}`}>
            {when(event.at)}: {stepWords(event.what)}
            {event.by_name ? ` by ${event.by_name}` : ""}
            {event.reason ? `. ${event.reason}` : ""}
          </li>
        ))}
      </ol>
    </details>
  );
}

function Order({ me, order, org, people }: Part & { people: People | null }) {
  const working = order.status === "in_progress";
  const open = !isLocked(order.status);
  const ids = ["complete", ...order.checks.map((check) => check.id)];
  return (
    // The work beside its notes where there is room, such as on a tablet sideways.
    <div className="@container">
      <div className="grid grid-cols-1 gap-x-10 gap-y-6 @3xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-6">
          <header className="space-y-1">
            <p className="text-muted-foreground">{order.number}</p>
            <h1 className="text-2xl font-semibold break-words">
              {order.title}
            </h1>
            <p className="break-words">{placeWords(order.place)}</p>
            <OrderLine me={me.id} now={Date.now()} order={order} />
            <p className="text-muted-foreground">
              Reported {when(order.created_at)}
              {order.requested_by_name ? ` by ${order.requested_by_name}` : ""}
            </p>
          </header>
          {order.description ? (
            <p className="break-words whitespace-pre-wrap">
              {order.description}
            </p>
          ) : null}
          {!isOver(order.status) &&
          order.history.some(({ what }) => what === "finding_accepted") ? (
            <p className="border-l-2 pl-3">
              The fault behind this work was accepted as it is. Whoever has the
              work decides whether it goes on.
            </p>
          ) : null}
          <NextStep me={me} order={order} org={org} />
          {me.assign && !isOver(order.status) ? (
            <GiveForm me={me} order={order} org={org} people={people} />
          ) : null}
          <WorkSheet
            action={workAt(org, order.id)}
            checks={order.checks}
            finishing={working}
            may={{ complete: me.complete, tick: me.tick && working }}
            once={Object.fromEntries(ids.map((id) => [id, randomUUID()]))}
            opening={order.opening}
            version={order.version}
          />
          {working && me.pause ? <Pause order={order} org={org} /> : null}
        </div>
        <div className="space-y-6">
          {" "}
          <section aria-labelledby="notes" className="space-y-3">
            <h2 className="text-lg font-semibold" id="notes">
              Notes and photos
            </h2>
            <Lines order={order} org={org} />
            {open && me.photo ? (
              <OrderPhotos
                action={`${workAt(org, order.id)}/photo`}
                address={`/api/photos/${encodeURIComponent(org)}`}
                number={order.number}
              />
            ) : null}
            {open && me.note ? <AddNote order={order} org={org} /> : null}
          </section>
          <History order={order} />
        </div>
      </div>
    </div>
  );
}

const conflict = { conflict: WORK_CONFLICT };

export default async function WorkOrderPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  return (
    <ReportFrame
      load={(token) => loadOrder(token, org, id)}
      org={org}
      part="Work orders"
      path={`/${org}/work/${id}`}
      title="work order"
      what="The work order"
      words={{
        "work-check": { conflict: TICK_REFUSED },
        "work-close": conflict,
        "work-complete": conflict,
        "work-give": { conflict: GIVE_CONFLICT },
        "work-note": conflict,
        "work-pause": conflict,
        "work-photo": conflict,
        "work-return": conflict,
        "work-start": conflict,
        "work-take": conflict,
      }}
    >
      {({ me, order, people }) => (
        <>
          <a className={LINK} href={`/${encodeURIComponent(org)}/work`}>
            All work orders
          </a>
          <Order me={me} order={order} org={org} people={people} />
        </>
      )}
    </ReportFrame>
  );
}
