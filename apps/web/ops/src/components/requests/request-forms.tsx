import { randomUUID } from "node:crypto";
import type { SenderRequestDetail } from "@barrelsgd/api-client";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK } from "@/components/report-frame";
import { itemsPrint } from "@/lib/requests/inputs";
import type { Choices } from "@/lib/requests/load";

const MAX = 1000;
const PRESSED =
  "hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4";

interface FormProps {
  api: string;
  request: SenderRequestDetail;
}

/** Sent back, so a step that a colleague took meanwhile is not overlooked. */
function Seen({ request }: { request: SenderRequestDetail }) {
  return (
    <>
      <input name="seen" type="hidden" value={request.history.length} />
      <input name="items" type="hidden" value={itemsPrint(request)} />
    </>
  );
}

function TextBox({
  hint,
  label,
  name,
  required = false,
}: {
  hint?: string;
  label: string;
  name: string;
  required?: boolean;
}) {
  return (
    <label className="block">
      {label}
      {hint ? (
        <span className="text-muted-foreground block text-sm">{hint}</span>
      ) : null}
      <textarea
        className={FIELD}
        maxLength={MAX}
        name={name}
        required={required}
        rows={4}
      />
    </label>
  );
}

function TakeForm({ api, me, request }: FormProps & { me: string }) {
  const can = new Set(request.steps);
  const mine = request.assignee_user_id === me;
  return (
    <div className="flex flex-wrap gap-2">
      {can.has("assign") && !mine ? (
        <KeptForm action={api}>
          <Seen request={request} />
          <button
            className={request.assignee_user_id ? LINK : BUTTON}
            name="change"
            type="submit"
            value="take"
          >
            {request.assignee_user_id ? "Take it over" : "Take it"}
          </button>
        </KeptForm>
      ) : null}
      {can.has("start") && (mine || !can.has("assign")) ? (
        <KeptForm action={api}>
          <Seen request={request} />
          <button className={BUTTON} name="change" type="submit" value="start">
            {request.state === "waiting_for_sender"
              ? "The sender answered: go on"
              : "Start work"}
          </button>
        </KeptForm>
      ) : null}
    </div>
  );
}

function AssignForm({
  api,
  choices,
  request,
}: FormProps & { choices: Choices | null }) {
  if (!choices) return <p>The list of colleagues could not be read.</p>;
  const { people } = choices;
  // Somebody who left, or a team taken out of the settings, still has it now.
  const holder = request.assignee_user_id;
  const gone = holder && !people.some((person) => person.user_id === holder);
  const teams = new Set([
    ...(request.team ? [request.team] : []),
    ...choices.teams,
  ]);
  return (
    <details>
      <summary className={PRESSED}>Give it to somebody</summary>
      <KeptForm action={api} className="mt-3 space-y-4" comesBack>
        <input name="change" type="hidden" value="assign" />
        <Seen request={request} />
        <label className="block">
          Person
          <select
            className={FIELD}
            defaultValue={holder ?? ""}
            name="assignee_user_id"
          >
            <option value="">Nobody</option>
            {gone ? (
              <option value={holder}>
                {request.assignee_name ?? "A colleague without a name"} (can no
                longer open it)
              </option>
            ) : null}
            {people.map(({ name, user_id }) => (
              <option key={user_id} value={user_id}>
                {name ?? "A colleague without a name"}
              </option>
            ))}
          </select>
        </label>
        {teams.size > 0 ? (
          <label className="block">
            Team
            <select
              className={FIELD}
              defaultValue={request.team ?? ""}
              name="team"
            >
              <option value="">No team</option>
              {[...teams].map((team) => (
                <option key={team} value={team}>
                  {team}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <>
            <input name="team" type="hidden" value="" />
            <p className="text-muted-foreground">
              No team is listed in the settings yet.
            </p>
          </>
        )}
        <button className={BUTTON} type="submit">
          Save
        </button>
      </KeptForm>
    </details>
  );
}

function AskForm({ api, request }: FormProps) {
  return (
    <details>
      <summary className={PRESSED}>Ask the sender a question</summary>
      <KeptForm action={api} className="mt-3 space-y-4" comesBack>
        <input name="change" type="hidden" value="wait" />
        <Seen request={request} />
        <TextBox
          hint={
            request.kind === "assistance"
              ? "It is mailed to the sender. Say how to answer, for example with a phone number: this mail does not point to the contact form, because other people read that inbox."
              : "It is mailed to the sender, who answers with the contact form of the website."
          }
          label="Question"
          name="answer"
          required
        />
        <button className={BUTTON} type="submit">
          Mail the question
        </button>
      </KeptForm>
    </details>
  );
}

/** One box and the two ways to end it, so a change of mind keeps the text. */
function CloseForm({ api, request }: FormProps) {
  const can = new Set(request.steps);
  const [good, bad] = request.needs_approval
    ? (["approve", "reject"] as const)
    : (["complete", "decline"] as const);
  if (!(can.has(good) || can.has(bad))) return null;
  const words = {
    approve: "Approve and mail it",
    complete: "Mark as done and mail it",
    decline: "Decline and mail it",
    reject: "Refuse and mail it",
  };
  const removed = request.contact_removed_at !== null;
  return (
    <details>
      <summary className={PRESSED}>
        {request.needs_approval ? "Decide" : "Answer and close"}
      </summary>
      <KeptForm action={api} className="mt-3 space-y-4" comesBack>
        <Seen request={request} />
        {request.kind === "footage" ? (
          <>
            <p>
              {removed
                ? "The contact details were removed. Nothing will be mailed."
                : "We email only your decision and ask the sender to call the airport with their reference. No footage or links are sent."}
            </p>
            <input
              name="answer"
              type="hidden"
              value="Call the airport and give your reference to discuss the next steps. No footage is sent by email."
            />
          </>
        ) : (
          <TextBox
            hint={
              removed
                ? "The contact details were removed, so nothing is mailed and this text is not kept."
                : `The sender reads this. To ${request.needs_approval ? "refuse" : "decline"}, give the reason. Otherwise it may stay empty.`
            }
            label={removed ? "Reason" : "Answer to the sender"}
            name="answer"
          />
        )}
        <div className="flex flex-wrap gap-2">
          {[good, bad]
            .filter((step) => can.has(step))
            .map((step) => (
              <button
                className={step === good ? BUTTON : LINK}
                key={step}
                name="change"
                type="submit"
                value={step}
              >
                {removed
                  ? words[step].replace(" and mail it", "")
                  : words[step]}
              </button>
            ))}
        </div>
      </KeptForm>
    </details>
  );
}

function NoteForm({ api }: { api: string }) {
  return (
    <details>
      <summary className={PRESSED}>Write an internal note</summary>
      <KeptForm
        action={api}
        className="mt-3 space-y-4"
        comesBack
        once={randomUUID()}
      >
        <input name="change" type="hidden" value="note" />
        <input
          name="opened_at"
          type="hidden"
          value={new Date().toISOString()}
        />
        <TextBox
          hint="Only colleagues read it. It is removed together with the contact details."
          label="Note"
          name="text"
          required
        />
        <button className={BUTTON} type="submit">
          Save the note
        </button>
      </KeptForm>
    </details>
  );
}

function ReopenForm({ api, request }: FormProps) {
  return (
    <details>
      <summary className={PRESSED}>Open it again</summary>
      <KeptForm action={api} className="mt-3 space-y-4" comesBack>
        <input name="change" type="hidden" value="reopen" />
        <Seen request={request} />
        <TextBox
          hint="For colleagues. The sender is only told that the request is looked at again."
          label="Reason"
          name="reason"
          required
        />
        <button className={BUTTON} type="submit">
          Open it again
        </button>
      </KeptForm>
    </details>
  );
}

/** What this person may do now. FastAPI says which steps those are. */
export function RequestForms({
  choices,
  ...props
}: FormProps & { choices: Choices | null; me: string }) {
  const { api, request } = props;
  const can = new Set(request.steps);
  if (can.size === 0) {
    return (
      <p className="text-muted-foreground">You can read this request only.</p>
    );
  }
  return (
    <section aria-labelledby="do" className="space-y-3 border-t pt-4">
      <h2 className="text-lg font-semibold" id="do">
        What to do now
      </h2>
      <TakeForm {...props} />
      {can.has("wait") ? <AskForm {...props} /> : null}
      <CloseForm {...props} />
      {can.has("reopen") ? <ReopenForm {...props} /> : null}
      {can.has("note") ? <NoteForm api={api} /> : null}
      {can.has("assign") ? <AssignForm choices={choices} {...props} /> : null}
    </section>
  );
}
