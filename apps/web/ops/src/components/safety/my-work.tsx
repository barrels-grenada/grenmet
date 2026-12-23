import type {
  CaseWaitingGroup,
  CaseWaitingItem,
  CaseWaitingKind,
  CaseWorkPublic,
} from "@barrelsgd/api-client";
import { LINK } from "@/components/safety/parts";
import { day } from "@/lib/safety/words";

const GROUPS: Record<
  CaseWaitingKind,
  { part?: "investigation" | "risk"; title: string }
> = {
  returned: {
    part: "investigation",
    title: "Your investigations that came back",
  },
  own_action: { title: "Your corrective actions" },
  approve: { part: "investigation", title: "Investigations to approve" },
  accept: { part: "risk", title: "Risks to accept or not" },
  verify: { title: "Done actions to check" },
};
const SHOWN = 5;

function Row({
  base,
  item,
  part,
}: {
  base: string;
  item: CaseWaitingItem;
  part?: string;
}) {
  const place = item.action_id ?? part;
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <a
          className={`${LINK} wrap-anywhere`}
          href={`${base}/${encodeURIComponent(item.case_id)}${place ? `#${place}` : ""}`}
        >
          {item.action_title ?? item.title}
        </a>
        {item.action_title ? (
          <p className="text-muted-foreground text-sm wrap-anywhere">
            {item.title}
          </p>
        ) : null}
      </div>
      <span className="text-sm">
        {item.reference}
        {item.due_date ? `, due ${day(item.due_date)}` : ""}
      </span>
    </li>
  );
}

function Group({ base, group }: { base: string; group: CaseWaitingGroup }) {
  const { count, items, kind } = group;
  const { part, title } = GROUPS[kind];
  const rows = items.map((item) => (
    <Row
      base={base}
      item={item}
      key={item.action_id ?? item.case_id}
      part={part}
    />
  ));
  return (
    <div>
      <h3 className="text-sm font-semibold">
        {title} ({count})
      </h3>
      <ul className="divide-border divide-y">{rows.slice(0, SHOWN)}</ul>
      {rows.length > SHOWN ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Show {rows.length - SHOWN} more
          </summary>
          <ul className="border-border divide-border divide-y border-t">
            {rows.slice(SHOWN)}
          </ul>
        </details>
      ) : null}
      {count > items.length ? (
        <p className="text-muted-foreground text-sm">
          The first {items.length} are shown. The next ones appear here when
          these are done.
        </p>
      ) : null}
    </div>
  );
}

/** What waits for this person, before anything else on the page. */
export function NeedsMe({
  base,
  work,
}: {
  /** The address of the programme's issues, without a slash at the end. */
  base: string;
  /** Null when it could not be read: "nothing" would be a guess. */
  work: CaseWorkPublic | null;
}) {
  const groups = work?.waiting_groups.filter((g) => g.count > 0) ?? [];
  return (
    <section
      aria-labelledby="needs-me"
      className="bg-secondary dark:bg-muted space-y-4 rounded-lg p-4"
    >
      <h2 className="font-semibold" id="needs-me">
        Needs you first
      </h2>
      {work ? null : (
        <p className="text-sm" role="status">
          What waits for you could not be loaded. Reload the page to try again.
        </p>
      )}
      {work && groups.length === 0 ? (
        <p className="text-sm">Nothing waits for you.</p>
      ) : null}
      {groups.map((group) => (
        <Group base={base} group={group} key={group.kind} />
      ))}
    </section>
  );
}
