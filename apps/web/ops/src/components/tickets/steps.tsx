import { randomUUID } from "node:crypto";
import type {
  TicketDetailPublic,
  TicketKind,
  TicketPerson,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK } from "@/components/report-frame";
import { WHAT_MAX } from "@/lib/tickets/inputs";
import { KINDS, NO_NAME } from "@/lib/tickets/words";

const WIDE = "w-full justify-center sm:w-auto";

/** A step that opens on demand, also without scripts. */
function Fold({ children, title }: { children: ReactNode; title: string }) {
  return (
    <details className="rounded-md border">
      <summary className="hover:bg-muted focus-visible:ring-ring min-h-12 cursor-pointer rounded-md px-4 py-3 font-medium outline-none focus-visible:ring-2">
        {title}
      </summary>
      <div className="border-t p-4">{children}</div>
    </details>
  );
}

function Words({
  hint,
  label,
  optional = false,
}: {
  hint?: string;
  label: string;
  optional?: boolean;
}) {
  return (
    <label className="block font-medium">
      {label}
      {optional ? <span className="font-normal"> (optional)</span> : null}
      {hint ? (
        <span className="text-muted-foreground block text-sm font-normal">
          {hint}
        </span>
      ) : null}
      <textarea
        className={`${FIELD} font-normal`}
        maxLength={WHAT_MAX}
        minLength={3}
        name="text"
        required={!optional}
        rows={3}
      />
    </label>
  );
}

/** Every step says which version of the ticket the person saw. */
function StepForm({
  children,
  step,
  ticket,
}: {
  children: ReactNode;
  step: "assign" | "finish" | "pass-on" | "reopen" | "withdraw";
  ticket: TicketDetailPublic;
}) {
  return (
    <KeptForm
      action={`/api/tickets/${ticket.id}/${step}`}
      className="space-y-4"
      comesBack
    >
      <input name="version" type="hidden" value={ticket.version} />
      {children}
    </KeptForm>
  );
}

/** Take it with one press: nobody has to choose themselves from a list. */
function Take({ me, ticket }: { me: string; ticket: TicketDetailPublic }) {
  return (
    <StepForm step="assign" ticket={ticket}>
      <input name="person_id" type="hidden" value={me} />
      <button className={`${BUTTON} ${WIDE}`} type="submit">
        Take it
      </button>
    </StepForm>
  );
}

function Give({
  me,
  people,
  ticket,
}: {
  me: string;
  people: readonly TicketPerson[] | null;
  ticket: TicketDetailPublic;
}) {
  if (people === null) {
    return (
      <p className="text-muted-foreground" role="alert">
        The list of colleagues could not be loaded, so the ticket cannot be
        given to somebody now. Try again in a moment.
      </p>
    );
  }
  const others = people.filter(
    ({ id }) => id !== me && id !== ticket.assignee?.id
  );
  if (others.length === 0) return null;
  return (
    <Fold title="Give it to a colleague">
      <StepForm step="assign" ticket={ticket}>
        <label className="block font-medium">
          Who takes it
          <select
            className={`${FIELD} font-normal`}
            defaultValue=""
            name="person_id"
            required
          >
            <option disabled value="">
              Choose a person
            </option>
            {others.map(({ id, name }) => (
              <option key={id} value={id}>
                {name ?? NO_NAME}
              </option>
            ))}
          </select>
        </label>
        <button className={`${LINK} ${WIDE}`} type="submit">
          Give it
        </button>
      </StepForm>
    </Fold>
  );
}

function PassOn({
  kinds,
  ticket,
}: {
  /** The other kinds that somebody looks after now. */
  kinds: readonly TicketKind[];
  ticket: TicketDetailPublic;
}) {
  if (kinds.length === 0) return null;
  return (
    <Fold title="Wrong team? Pass it on">
      <StepForm step="pass-on" ticket={ticket}>
        <label className="block font-medium">
          Which team
          <select
            className={`${FIELD} font-normal`}
            data-draft-start=""
            defaultValue={kinds.length === 1 ? kinds[0] : ""}
            name="kind"
            required
          >
            {kinds.length === 1 ? null : (
              <option disabled value="">
                Choose a team
              </option>
            )}
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {KINDS[kind].team}: {KINDS[kind].name}
              </option>
            ))}
          </select>
        </label>
        <Words
          hint="The person who reported it reads this too."
          label="Why"
          optional
        />
        <button className={`${LINK} ${WIDE}`} type="submit">
          Pass it on
        </button>
      </StepForm>
    </Fold>
  );
}

function Finish({ ticket }: { ticket: TicketDetailPublic }) {
  return (
    <StepForm step="finish" ticket={ticket}>
      <Words
        hint="The person who reported it reads this."
        label="What was done"
      />
      <button className={`${BUTTON} ${WIDE}`} type="submit">
        It is done
      </button>
    </StepForm>
  );
}

function Reopen({ ticket }: { ticket: TicketDetailPublic }) {
  return (
    <Fold title={ticket.is_mine ? "It is still broken" : "Open it again"}>
      <StepForm step="reopen" ticket={ticket}>
        <Words label="What is still wrong" />
        <button className={`${BUTTON} ${WIDE}`} type="submit">
          Open it again
        </button>
      </StepForm>
    </Fold>
  );
}

function Withdraw({ ticket }: { ticket: TicketDetailPublic }) {
  return (
    <Fold title="I no longer need this">
      <StepForm step="withdraw" ticket={ticket}>
        <p>The ticket closes, and nobody works on it any more.</p>
        <button className={`${LINK} ${WIDE}`} type="submit">
          Close my ticket
        </button>
      </StepForm>
    </Fold>
  );
}

/** What this person may do with the ticket now. The API said so (`can`). */
export function Steps({
  kinds,
  me,
  people,
  ticket,
}: {
  kinds: readonly TicketKind[];
  me: string;
  people: readonly TicketPerson[] | null;
  ticket: TicketDetailPublic;
}) {
  const { can } = ticket;
  if (!Object.values({ ...can, write: false }).some(Boolean)) return null;
  const mine = ticket.assignee?.id === me;
  return (
    <section aria-labelledby="steps" className="space-y-4">
      <h2 className="text-lg font-semibold" id="steps">
        What now
      </h2>
      {can.assign && !mine ? <Take me={me} ticket={ticket} /> : null}
      {can.finish && mine ? <Finish ticket={ticket} /> : null}
      {can.finish && !mine ? (
        <Fold title="It is done already">
          <Finish ticket={ticket} />
        </Fold>
      ) : null}
      {can.assign ? <Give me={me} people={people} ticket={ticket} /> : null}
      {can.pass_on ? <PassOn kinds={kinds} ticket={ticket} /> : null}
      {can.reopen ? <Reopen ticket={ticket} /> : null}
      {can.withdraw ? <Withdraw ticket={ticket} /> : null}
    </section>
  );
}

/** A message, which the person who reported it and the team both read. */
export function Write({ ticket }: { ticket: TicketDetailPublic }) {
  if (!ticket.can.write) return null;
  return (
    <KeptForm
      action={`/api/tickets/${ticket.id}/write`}
      className="space-y-4"
      comesBack
      once={randomUUID()}
    >
      <input name="kind" type="hidden" value={ticket.kind} />
      <Words
        hint={
          ticket.is_mine
            ? `${KINDS[ticket.kind].team} reads it.`
            : "The person who reported it and your team read it."
        }
        label="Write a message"
      />
      <button className={`${LINK} ${WIDE}`} type="submit">
        Send the message
      </button>
    </KeptForm>
  );
}
