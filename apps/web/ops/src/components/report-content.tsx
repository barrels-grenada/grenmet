import type {
  OpsLogReportContent,
  OpsLogReportLine,
  OpsLogReportPart,
} from "@barrelsgd/api-client";
import { CircleDashed, EyeOff, TriangleAlert } from "lucide-react";
import { when } from "@/lib/report-format";

export const OWN_FIELDS = [
  {
    name: "staffing",
    title: "Staffing",
    hint: "Who was short, extra or changed shift. Write roles, not reasons of health.",
  },
  {
    name: "equipment",
    title: "Equipment out of service",
    hint: "What does not work, since when, and what is used instead.",
  },
  {
    name: "works",
    title: "Works in progress",
    hint: "Where people are working and what is closed.",
  },
  {
    name: "remark",
    title: "Remark for management",
    hint: "The one thing management should know about this day.",
  },
] as const;

const RECORD_PAGES: Record<string, string> = {
  "incidents.incident": "incidents",
  "opslog.entry": "log/entries",
  "opslog.handover": "log/handovers",
  "opslog.daily_report": "daily",
};

/** The page of a record this app can show, or null. */
export function recordPage(
  base: string,
  kind: string | null | undefined,
  id: string | null | undefined
): string | null {
  const page = kind ? RECORD_PAGES[kind] : undefined;
  return page && id ? `${base}/${page}/${encodeURIComponent(id)}` : null;
}

export function NotReported({ note }: { note?: string | null }) {
  return (
    <p className="text-muted-foreground flex items-start gap-2">
      <CircleDashed aria-hidden="true" className="mt-1 size-4 shrink-0" />
      <span>
        <span className="text-foreground font-medium">Not reported.</span>{" "}
        {note}
      </span>
    </p>
  );
}

export function Late() {
  return (
    <span className="text-destructive inline-flex items-center gap-1 font-semibold">
      <TriangleAlert aria-hidden="true" className="size-4" />
      Late
    </span>
  );
}

function Line({ base, line }: { base: string; line: OpsLogReportLine }) {
  const page = recordPage(base, line.kind, line.id);
  const facts = [
    line.at ? when(line.at) : null,
    ...line.details,
    line.person_name,
  ].filter(Boolean);
  return (
    <li className="space-y-1 py-3">
      <p className="break-words whitespace-pre-wrap">
        {page ? (
          <a
            className="underline underline-offset-2 max-lg:inline-block max-lg:min-h-11 max-lg:max-w-full max-lg:content-center"
            href={page}
          >
            {line.text}
          </a>
        ) : (
          line.text
        )}
      </p>
      {facts.length > 0 || line.late ? (
        <p className="text-muted-foreground flex flex-wrap gap-x-3 text-sm whitespace-pre-wrap">
          {line.late ? <Late /> : null}
          {facts.join(" · ")}
        </p>
      ) : null}
    </li>
  );
}

/** Lines under their own headings, in the order the report gives them. */
function grouped(lines: OpsLogReportLine[]) {
  const groups: { name: string | null; lines: OpsLogReportLine[] }[] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    if (last && last.name === line.group) last.lines.push(line);
    else groups.push({ name: line.group, lines: [line] });
  }
  return groups;
}

function PartBody({ base, part }: { base: string; part: OpsLogReportPart }) {
  if (part.state === "hidden") {
    return (
      <p className="text-muted-foreground flex items-start gap-2">
        <EyeOff aria-hidden="true" className="mt-1 size-4 shrink-0" />
        {part.note}
      </p>
    );
  }
  if (part.state === "not_reported") return <NotReported note={part.note} />;
  const leftOut = part.total - part.lines.length;
  return (
    <>
      {grouped(part.lines).map((group) => (
        <div key={group.name ?? ""}>
          {group.name ? (
            <h3 className="pt-3 font-semibold">{group.name}</h3>
          ) : null}
          <ul className="divide-y">
            {group.lines.map((line, index) => (
              <Line
                base={base}
                key={`${line.id ?? line.at ?? ""} ${index.toString()}`}
                line={line}
              />
            ))}
          </ul>
        </div>
      ))}
      {leftOut > 0 ? (
        <p className="border-destructive rounded-md border px-4 py-2">
          {leftOut} more {leftOut === 1 ? "is" : "are"} not listed here. Open
          the log to read what is missing.
        </p>
      ) : null}
    </>
  );
}

/** What the system gathered. The same on the draft and on a sent version. */
export function ReportParts({
  base,
  content,
}: {
  base: string;
  content: OpsLogReportContent;
}) {
  return content.parts.map((part) => (
    <section
      aria-labelledby={`part-${part.key}`}
      className="space-y-1 border-t pt-4"
      key={part.key}
    >
      <h2 className="text-lg font-semibold" id={`part-${part.key}`}>
        {part.title}
        {part.state === "reported" ? ` (${part.total})` : ""}
      </h2>
      <PartBody base={base} part={part} />
      {part.gaps.map((gap) => (
        <p className="border-destructive rounded-md border px-4 py-2" key={gap}>
          {gap}
        </p>
      ))}
    </section>
  ));
}

export function OwnParts({ content }: { content: OpsLogReportContent }) {
  return OWN_FIELDS.map(({ name, title }) => (
    <section
      aria-labelledby={`own-${name}`}
      className="space-y-1 border-t pt-4"
      key={name}
    >
      <h2 className="text-lg font-semibold" id={`own-${name}`}>
        {title}
      </h2>
      {content.own[name] ? (
        <p className="break-words whitespace-pre-wrap">{content.own[name]}</p>
      ) : (
        <NotReported />
      )}
    </section>
  ));
}
