import type {
  HandoverItem,
  HandoverLine,
  HandoverPublic,
  RemovalReason,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { grenadaClock } from "@/lib/shift/clock";
import { correctionsOf, HEADINGS } from "@/lib/shift/handover";
import { grenadaDay } from "@/lib/shift/shift-status";

/** Why words about a person were removed. */
export const REASONS: Record<RemovalReason, string> = {
  requested: "The person asked for it",
  not_needed: "Not needed for the handover",
  mistake: "Written by mistake",
};

/** "24 Dec 14:05" in Grenada. */
export function when(iso: string, includeYear = false): string {
  const at = new Date(iso);
  const day = new Date(`${grenadaDay(at)}T00:00:00Z`).toLocaleDateString(
    "en-GB",
    {
      day: "numeric",
      month: "short",
      year: includeYear ? "numeric" : undefined,
      timeZone: "UTC",
    }
  );
  return `${day} ${grenadaClock(at)}`;
}

/** A shift with its day and times, as the title of its handover. */
export const heading = (title: string, from: string, to: string) =>
  `${title}, ${when(from)} to ${grenadaClock(new Date(to))}`;

/** What the system filled in under one heading, each with its source and time. */
export function FilledLines({ lines }: { lines: readonly HandoverLine[] }) {
  if (lines.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm">
      {lines.map((line) => (
        <li key={`${line.source}-${line.as_of}-${line.text}`}>
          <span className="break-words">{line.text}</span>{" "}
          <span className="text-muted-foreground text-xs">
            {line.source}
            {line.as_of ? `, ${when(line.as_of)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ItemText({ item }: { item: HandoverItem }) {
  return (
    <div className="min-w-0 flex-1 text-sm">
      <p className="break-words">{item.text}</p>
      <p className="text-muted-foreground text-xs">
        {item.kind === "fault" ? "Fault" : "Action"}, since{" "}
        {when(item.opened_at)}
        {item.told ? `. Told: ${item.told}` : ""}
      </p>
      {item.update ? (
        <p className="text-xs break-words">
          {item.update}
          {item.updated_at ? ` (${when(item.updated_at)})` : ""}
        </p>
      ) : null}
    </div>
  );
}

function Signatures({ handover }: { handover: HandoverPublic }) {
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-muted-foreground text-xs">Handed over by</dt>
        <dd>
          {handover.created_by_name ?? "Name not shown"},{" "}
          {when(handover.created_at)}
        </dd>
      </div>
      <div>
        <dt className="text-muted-foreground text-xs">Taken over by</dt>
        <dd>
          {handover.accepted_at
            ? `${handover.accepted_by_name ?? "Name not shown"}, ${when(handover.accepted_at)}`
            : "Nobody yet"}
        </dd>
        {handover.remark ? (
          <dd className="break-words">{handover.remark}</dd>
        ) : null}
      </div>
    </dl>
  );
}

/** What an administrator took out: "[…]" stands in its place. */
function Removals({
  correctable,
  canAdd,
  handover,
}: {
  correctable: boolean;
  canAdd: boolean;
  handover: HandoverPublic;
}) {
  if (handover.removals.length === 0) return null;
  let advice = "If it now says something else, tell the shift that is on duty.";
  if (correctable) advice = "Correct it if it now says something else.";
  if (canAdd) advice = "Add a correction if the meaning has changed.";
  return (
    <ul className="text-muted-foreground space-y-1 text-xs">
      {handover.removals.map((removal) => (
        <li key={removal.removed_at}>
          Words removed in{" "}
          {removal.places === 1 ? "1 place" : `${removal.places} places`} ([…])
          by {removal.removed_by_name ?? "Name not shown"},{" "}
          {when(removal.removed_at)}. {REASONS[removal.reason]}.
        </li>
      ))}
      {handover.created_by_me && !handover.corrected_by_id ? (
        <li className="text-foreground">Read the handover again. {advice}</li>
      ) : null}
    </ul>
  );
}

/** One handover as it was signed: faults and actions first, then the headings. */
export function HandoverView({
  canAdd,
  correctable = false,
  handover,
}: {
  canAdd: boolean;
  /** Whether this page offers its signer to correct it: only the newest one. */
  correctable?: boolean;
  handover: HandoverPublic;
}) {
  const corrections = correctionsOf(handover);
  return (
    <div className="space-y-4">
      {handover.items.length > 0 ? (
        <section>
          <h3 className="text-sm font-medium">Faults and actions</h3>
          <ul className="divide-y">
            {handover.items.map((item) => (
              <li className="flex items-start gap-3 py-2" key={item.key}>
                <ItemText item={item} />
                <Badge
                  variant={
                    item.state === "open" ? "light-warning" : "light-success"
                  }
                >
                  {item.state === "open" ? "Open" : "Closed"}
                </Badge>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {HEADINGS.map(({ key, title }) => {
        const lines = handover.lines.filter((line) => line.heading === key);
        const note = handover.notes.find((entry) => entry.heading === key);
        if (lines.length === 0 && !note) return null;
        return (
          <section className="space-y-1" key={key}>
            <h3 className="text-sm font-medium">{title}</h3>
            {note ? (
              <p className="text-sm break-words whitespace-pre-wrap">
                {note.text}
              </p>
            ) : null}
            <FilledLines lines={lines} />
          </section>
        );
      })}
      {handover.lines.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          The lines with a source were filled in on the page of the person who
          handed over, and are kept as that person signed them. They were not
          compared with the records again.
        </p>
      ) : null}
      <Signatures handover={handover} />
      {corrections.length ? (
        <section className="space-y-2 border-t pt-4 text-sm">
          <h3 className="font-medium">Corrections added after signing</h3>
          <ol className="space-y-3">
            {corrections.map((note) => (
              <li
                className="border-primary border-l-2 pl-3"
                key={note.created_at}
              >
                <p className="break-words whitespace-pre-wrap">{note.text}</p>
                <p className="text-muted-foreground text-xs">
                  {note.created_by_name ?? "Name not shown"},{" "}
                  <time dateTime={note.created_at}>
                    {when(note.created_at, true)} Grenada time
                  </time>
                </p>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <Removals canAdd={canAdd} correctable={correctable} handover={handover} />
    </div>
  );
}
