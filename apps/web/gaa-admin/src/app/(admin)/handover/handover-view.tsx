import type {
  HandoverItem,
  HandoverLine,
  HandoverPublic,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { HEADINGS } from "@/lib/shift/handover";
import { grenadaClock, grenadaDay } from "@/lib/shift/shift-status";

/** "24 Dec 14:05" in Grenada. */
export function when(iso: string): string {
  const at = new Date(iso);
  const day = new Date(`${grenadaDay(at)}T00:00:00Z`).toLocaleDateString(
    "en-GB",
    { day: "numeric", month: "short", timeZone: "UTC" }
  );
  return `${day} ${grenadaClock(at)}`;
}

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

/** One handover as it was signed: faults and actions first, then the headings. */
export function HandoverView({ handover }: { handover: HandoverPublic }) {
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
      <Signatures handover={handover} />
    </div>
  );
}
