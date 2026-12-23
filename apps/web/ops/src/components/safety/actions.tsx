import type { CaseActionPublic, CaseDetail } from "@barrelsgd/api-client";
import { CircleAlert } from "lucide-react";
import {
  DateField,
  Fold,
  Prose,
  Section,
  SelectField,
  TextField,
} from "@/components/safety/parts";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { RoleHint } from "@/components/safety/stage";
import type { IssuePage, Person } from "@/lib/safety/load";
import { seenPrint } from "@/lib/safety/seen";
import { day, dueWords, when } from "@/lib/safety/words";
import type { Rights } from "@/lib/safety/work";
import { isLate } from "@/lib/safety/work";

const DONE = {
  done: "Done, waiting to be checked",
  verified: "Done and checked",
} as const;

/** How an action stands. Late is a sign and words, not only a colour. */
export function ActionState({
  action,
  today,
}: {
  action: CaseActionPublic;
  today: string;
}) {
  if (action.status !== "open") {
    return <span className="text-sm font-medium">{DONE[action.status]}</span>;
  }
  const words = dueWords(action.due_date, today);
  return isLate(action, today) ? (
    <span className="border-destructive bg-destructive/10 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold">
      <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
      {words}
    </span>
  ) : (
    <span className="text-sm font-medium">{words}</span>
  );
}

function ActionFields({
  action,
  people,
  prefix,
}: {
  action?: CaseActionPublic;
  people: IssuePage["people"];
  prefix: string;
}) {
  const list: Person[] = [...people.list];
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
      {people.all ? null : (
        <p className="text-muted-foreground max-w-prose text-sm">
          You can choose yourself and the people already named in this issue.
          Only an owner or administrator can choose anybody in the organisation.
        </p>
      )}
    </>
  );
}

function Action({
  action,
  api,
  issue,
  me,
  people,
  rights,
  today,
}: {
  action: CaseActionPublic;
  api: string;
  issue: CaseDetail;
  me: string;
  people: IssuePage["people"];
  rights: Rights;
  today: string;
}) {
  const seen = seenPrint(issue, "action", action.id);
  const locked = issue.status === "closed";
  const mine = action.owner_user_id === me;
  const id = <input name="action" type="hidden" value={action.id} />;
  return (
    <li className="scroll-mt-20 space-y-3 py-5 first:pt-0" id={action.id}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-medium wrap-anywhere">{action.title}</h3>
        <ActionState action={action} today={today} />
      </div>
      <p className="text-muted-foreground text-sm">
        {mine ? "You are responsible" : (action.owner_name ?? "A colleague")},
        by {day(action.due_date)}
        {action.done_at ? `. Done ${when(action.done_at)}` : ""}
        {action.verified_at ? `. Checked ${when(action.verified_at)}` : ""}
      </p>
      {action.description ? <Prose>{action.description}</Prose> : null}
      {action.progress_note ? (
        <div className="border-border border-l-4 pl-3">
          <h4 className="text-sm font-semibold">Progress</h4>
          <Prose>{action.progress_note}</Prose>
        </div>
      ) : null}
      {!locked && action.status === "open" ? (
        <Fold open={mine} title="Report progress or mark as done">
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
      ) : null}
      {!locked && action.status === "done" && mine ? (
        <p className="text-sm">
          You are responsible for this action, so somebody else must check it.
        </p>
      ) : null}
      {!locked && action.status === "done" && !mine ? (
        <RoleHint rights={rights} what="check actions" />
      ) : null}
      {locked || action.status === "open" ? null : (
        <div className="flex flex-wrap items-start gap-3">
          {action.status === "done" && !mine ? (
            <SafetyForm action={`${api}/action-status`} seen={seen}>
              {id}
              <input name="status" type="hidden" value="verified" />
              <SafetySubmit>
                I checked it: it is done
                <span className="sr-only">: {action.title}</span>
              </SafetySubmit>
            </SafetyForm>
          ) : null}
          <SafetyForm action={`${api}/action-status`} seen={seen}>
            {id}
            <input name="status" type="hidden" value="open" />
            <SafetySubmit outline>
              Not done: open it again
              <span className="sr-only">: {action.title}</span>
            </SafetySubmit>
          </SafetyForm>
        </div>
      )}
      {locked || action.status === "verified" ? null : (
        <Fold title="Change the action, the person or the date">
          <SafetyForm action={`${api}/action-edit`} seen={seen}>
            {id}
            <ActionFields action={action} people={people} prefix={action.id} />
            <SafetySubmit>Save the changes</SafetySubmit>
          </SafetyForm>
        </Fold>
      )}
    </li>
  );
}

export function Actions({
  api,
  issue,
  me,
  people,
  rights,
  today,
}: {
  api: string;
  issue: CaseDetail;
  me: string;
  people: IssuePage["people"];
  rights: Rights;
  today: string;
}) {
  return (
    <Section id="actions" title="Corrective actions">
      {issue.actions.length ? (
        <ol className="divide-border divide-y">
          {issue.actions.map((action) => (
            <Action
              action={action}
              api={api}
              issue={issue}
              key={action.id}
              me={me}
              people={people}
              rights={rights}
              today={today}
            />
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground text-sm">
          {issue.status === "closed"
            ? "No corrective actions were recorded."
            : "No corrective actions yet."}
        </p>
      )}
      {issue.status === "closed" ? null : (
        <Fold
          open={issue.status === "actions" && issue.actions.length === 0}
          title="Add a corrective action"
        >
          <SafetyForm action={`${api}/action-new`}>
            <ActionFields people={people} prefix="new" />
            <SafetySubmit>Add the action</SafetySubmit>
          </SafetyForm>
        </Fold>
      )}
    </Section>
  );
}
