import { randomUUID } from "node:crypto";
import type { CaseActionPublic, CaseDetail } from "@barrelsgd/api-client";
import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";
import {
  DateField,
  Fold,
  Prose,
  Section,
  SelectField,
  TextField,
} from "@/components/safety/parts";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import type { People } from "@/lib/safety/load";
import { seenPrint } from "@/lib/safety/seen";
import { ACTION_STATES } from "@/lib/safety/standing";
import type { Who } from "@/lib/safety/words";
import { day, when } from "@/lib/safety/words";
import type { Rights } from "@/lib/safety/work";

const LATE =
  "border-destructive bg-destructive/10 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold";

/** Late is a sign and words, not only a colour. */
export function LateBadge({ children }: { children: ReactNode }) {
  return (
    <span className={LATE}>
      <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </span>
  );
}

/** How an action stands. FastAPI says whether it is late. */
function ActionState({ action }: { action: CaseActionPublic }) {
  if (action.overdue)
    return <LateBadge>Late, was due {day(action.due_date)}</LateBadge>;
  return (
    <span className="text-sm font-medium">
      {action.status === "open"
        ? `Due ${day(action.due_date)}`
        : ACTION_STATES[action.status]}
    </span>
  );
}

function PeopleNote({ people }: { people: People }) {
  const { gap, nameless } = people;
  const notes = [
    gap === "unread"
      ? "The list of people could not be loaded. You can choose yourself and the people already named in this issue, or reload the page."
      : "",
    gap === "more"
      ? "The organisation has more people than this list can show."
      : "",
    nameless > 0
      ? `${nameless} ${nameless === 1 ? "member has" : "members have"} no name in their account yet, so they cannot be chosen.`
      : "",
  ].filter(Boolean);
  return notes.length ? (
    <p className="text-muted-foreground max-w-prose text-sm">
      {notes.join(" ")}
    </p>
  ) : null;
}

function ActionFields({
  action,
  people,
  prefix,
}: {
  action?: CaseActionPublic;
  people: People;
  prefix: string;
}) {
  const list = [...people.list];
  if (action && !list.some((p) => p.id === action.owner_user_id)) {
    list.push({
      id: action.owner_user_id,
      name: action.owner_name ?? "The person named now",
    });
  }
  return (
    <>
      <TextField
        id={`${prefix}-title`}
        label="What must be done?"
        max={200}
        name="title"
        required
        value={action?.title}
      />
      <TextField
        id={`${prefix}-description`}
        label="Details"
        max={10_000}
        name="description"
        rows={3}
        value={action?.description}
      />
      <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <SelectField
          id={`${prefix}-owner`}
          label="Person responsible"
          name="owner"
          options={[{ id: "", name: "Choose a person" }, ...list]}
          required
          value={action?.owner_user_id}
        />
        <DateField
          id={`${prefix}-due`}
          label="To be done by"
          name="due"
          required
          type="date"
          value={action?.due_date}
        />
      </div>
      <PeopleNote people={people} />
    </>
  );
}

/** Why nobody but the right person sees the button to check a done action. */
function whoChecks(action: CaseActionPublic, me: string): string {
  if (!action.done_by)
    return "It is not recorded who marked this action as done, so it cannot be checked. Open it again first.";
  return [action.owner_user_id, action.done_by].includes(me)
    ? "You did this action or are responsible for it, so somebody else must check it."
    : "Somebody with the right to check actions must confirm it. It cannot be a person who did it.";
}

function Work({
  action,
  api,
  issue,
  me,
  people,
}: {
  action: CaseActionPublic;
  api: string;
  issue: CaseDetail;
  me: string;
  people: People;
}) {
  const seen = seenPrint(issue, "action", action.id);
  const id = <input name="action" type="hidden" value={action.id} />;
  if (action.status === "open") {
    return (
      <>
        <Fold
          open={action.owner_user_id === me}
          title="Report progress or mark as done"
        >
          <SafetyForm action={`${api}/action-progress`} seen={seen}>
            {id}
            <TextField
              hint="What is done, and where the proof can be found. This replaces the note above."
              id={`${action.id}-note`}
              label="Progress"
              max={2000}
              name="note"
              rows={3}
              value={action.progress_note}
            />
            <div className="flex flex-wrap gap-3">
              <SafetySubmit name="next" outline value="save">
                Save the note
              </SafetySubmit>
              <SafetySubmit name="next" value="done">
                Save and mark as done
              </SafetySubmit>
            </div>
          </SafetyForm>
        </Fold>
        <Fold title="Change the action, the person or the date">
          <SafetyForm action={`${api}/action-edit`} seen={seen}>
            {id}
            <ActionFields action={action} people={people} prefix={action.id} />
            <SafetySubmit>Save the changes</SafetySubmit>
          </SafetyForm>
        </Fold>
      </>
    );
  }
  const checked = seenPrint(issue, "action-check", action.id);
  return (
    <div className="flex flex-wrap items-start gap-3">
      {action.can_verify ? (
        <SafetyForm action={`${api}/action-status`} seen={checked}>
          {id}
          <input name="status" type="hidden" value="verified" />
          <SafetySubmit>
            I checked it: it is done
            <span className="sr-only">: {action.title}</span>
          </SafetySubmit>
        </SafetyForm>
      ) : null}
      <SafetyForm action={`${api}/action-status`} seen={checked}>
        {id}
        <input name="status" type="hidden" value="open" />
        <SafetySubmit outline>
          Not done: open it again
          <span className="sr-only">: {action.title}</span>
        </SafetySubmit>
      </SafetyForm>
    </div>
  );
}

interface Props {
  api: string;
  issue: CaseDetail;
  me: string;
  people: People;
  rights: Rights;
  who: Who;
}

function Action({
  action,
  api,
  issue,
  me,
  people,
  rights,
  who,
}: Props & { action: CaseActionPublic }) {
  const working = issue.status !== "closed";
  const mine = action.owner_user_id === me;
  return (
    <li className="scroll-mt-20 space-y-3 py-5 first:pt-0" id={action.id}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-medium wrap-anywhere">{action.title}</h3>
        <ActionState action={action} />
      </div>
      <p className="text-muted-foreground text-sm wrap-anywhere">
        {mine ? "You are responsible" : (action.owner_name ?? "A colleague")},
        by {day(action.due_date)}
        {action.done_at
          ? `. Marked as done${action.done_by ? ` by ${who(action.done_by, action.done_by_name)}` : ""}, ${when(action.done_at)}`
          : ""}
        {action.verified_at && action.verified_by
          ? `. Checked by ${who(action.verified_by, action.verified_by_name)}, ${when(action.verified_at)}`
          : ""}
      </p>
      {action.description ? <Prose>{action.description}</Prose> : null}
      {action.progress_note ? (
        <div className="border-border border-l-4 pl-3">
          <h4 className="text-sm font-semibold">Progress</h4>
          <Prose>{action.progress_note}</Prose>
        </div>
      ) : null}
      {working && action.status === "done" && !action.can_verify ? (
        <p className="max-w-prose text-sm">{whoChecks(action, me)}</p>
      ) : null}
      {working && action.status === "open" && mine && !rights.write ? (
        <p className="max-w-prose text-sm">
          Your role does not let you report progress here. Tell the safety
          manager when it is done.
        </p>
      ) : null}
      {working && rights.write ? (
        <Work action={action} api={api} issue={issue} me={me} people={people} />
      ) : null}
    </li>
  );
}

export function Actions(props: Props) {
  const { api, issue, people, rights } = props;
  return (
    <Section id="actions" title="Corrective actions">
      {issue.actions.length ? (
        <ol className="divide-border divide-y">
          {issue.actions.map((action) => (
            <Action {...props} action={action} key={action.id} />
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground text-sm">
          {issue.status === "closed"
            ? "No corrective actions were recorded."
            : "No corrective actions yet."}
        </p>
      )}
      {issue.status === "closed" || !rights.write ? null : (
        <Fold
          open={issue.status === "actions" && issue.actions.length === 0}
          title="Add a corrective action"
        >
          <SafetyForm action={`${api}/action-new`} once={randomUUID()}>
            <ActionFields people={people} prefix="new" />
            <SafetySubmit>Add the action</SafetySubmit>
          </SafetyForm>
        </Fold>
      )}
    </Section>
  );
}
