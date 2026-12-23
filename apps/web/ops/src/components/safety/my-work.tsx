import type { ReactNode } from "react";
import { ActionState } from "@/components/safety/actions";
import { LINK } from "@/components/safety/parts";
import type { Decision, MyWork, Rights } from "@/lib/safety/work";

const DECIDE: Record<Decision["kind"], string> = {
  accept: "Decide whether to accept the risk",
  approve: "Approve the investigation or send it back",
  verify: "Check that the action is done",
};
const SHOWN = 5;

function Row({
  children,
  href,
  title,
}: {
  children: ReactNode;
  href: string;
  title: string;
}) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3">
      <div className="min-w-0 flex-1 basis-60">
        <a className={`${LINK} wrap-anywhere`} href={href}>
          {title}
        </a>
      </div>
      {children}
    </li>
  );
}

function Rows({ rows, title }: { rows: ReactNode[]; title: string }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <h3 className="text-sm font-semibold">
        {title} ({rows.length})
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
    </div>
  );
}

/** Says how many issues the lists on the page know nothing about. */
export function UnreadIssues({
  overview: { beyond, unread },
}: {
  overview: { beyond: number; unread: number };
}) {
  const unknown = beyond + unread;
  return unknown > 0 ? (
    <p
      className="border-warning max-w-prose border-l-4 pl-3 text-sm"
      role="status"
    >
      The risk and the dates of {unknown} open{" "}
      {unknown === 1 ? "issue" : "issues"} could not be read, so{" "}
      {unknown === 1 ? "it is" : "they are"} not counted under “Needs you first”
      and not found by risk.
    </p>
  ) : null;
}

/** What waits for this person, before anything else on the page. */
export function NeedsMe({
  base,
  partly,
  rights,
  today,
  work,
}: {
  /** The address of the programme's issues, without a slash at the end. */
  base: string;
  /** Some issues could not be read, so "nothing" would be a guess. */
  partly: boolean;
  rights: Rights;
  today: string;
  work: MyWork;
}) {
  const at = (id: string, part = "") =>
    `${base}/${encodeURIComponent(id)}${part ? `#${part}` : ""}`;
  const own = work.actions.length + work.returned.length;
  const nothing =
    own === 0 && (rights === "unknown" || work.decisions.length === 0);
  let none = "Nothing waits for you.";
  if (partly) none = "Nothing found so far. Not every issue could be read.";
  else if (work.decisions.length > 0)
    none = "No corrective action or investigation of yours is open.";
  return (
    <section
      aria-labelledby="needs-me"
      className="bg-secondary dark:bg-muted space-y-4 rounded-lg p-4"
    >
      <h2 className="font-semibold" id="needs-me">
        Needs you first
      </h2>
      {nothing ? <p className="text-sm">{none}</p> : null}
      <Rows
        rows={work.returned.map((issue) => (
          <Row
            href={at(issue.id, "investigation")}
            key={issue.id}
            title={issue.title}
          >
            <span className="text-sm">{issue.reference}</span>
          </Row>
        ))}
        title="Investigations sent back to you"
      />
      <Rows
        rows={work.actions.map(({ action, issue }) => (
          <Row
            href={at(issue.id, action.id)}
            key={action.id}
            title={action.title}
          >
            <span className="flex items-center gap-3 text-sm">
              {issue.reference} <ActionState action={action} today={today} />
            </span>
          </Row>
        ))}
        title="Your corrective actions"
      />
      <Rows
        rows={work.decisions.map((d) => {
          const action = d.kind === "verify" ? d.action : null;
          const part = d.kind === "approve" ? "investigation" : "risk";
          return (
            <Row
              href={at(d.issue.id, action?.id ?? part)}
              key={`${d.kind}-${action?.id ?? d.issue.id}`}
              title={`${DECIDE[d.kind]}: ${action?.title ?? d.issue.title}`}
            >
              <span className="text-sm">{d.issue.reference}</span>
            </Row>
          );
        })}
        title={
          rights === "all"
            ? "Waiting for your decision"
            : "Waiting for a decision by somebody with the right to decide"
        }
      />
    </section>
  );
}
