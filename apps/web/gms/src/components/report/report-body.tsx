import type { ProductRow } from "@barrelsgd/gms/components/product-content";
import { productSections } from "@barrelsgd/gms/components/product-content";
import type { ProductContent } from "@barrelsgd/gms/products";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDownToLineIcon,
  ArrowUpToLineIcon,
  MoonIcon,
  SunriseIcon,
  SunsetIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import type { ReportPart } from "@/components/report/report-contents";
import { clock12, wallClockLabel, wallDateLabel } from "@/lib/clock";
import type { ReportTide } from "@/lib/report-summary";
import { reportTides } from "@/lib/report-summary";

const ISSUE_SECTION = "Issue details";
/** Of those details, what the masthead or the foot of the report says already. */
const SAID_ELSEWHERE = new Set([
  "area",
  "forecaster",
  "issuedAt",
  "validFrom",
  "validTo",
]);
/** Words for the desk, not the reader: "Systems — name, position, movement". */
const DESK_HINT = / — .*$|\s*\(Grenada\)$|(?<=phase) date$/u;
const NOT_IN_ID = /[^a-z0-9]+/gu;

/** Section names of the form, in the reader's words. */
const PART_NAMES: Record<string, string> = {
  Astronomy: "Sun and moon",
  [ISSUE_SECTION]: "About this issue",
};

const SKY_ICONS: Record<string, LucideIcon> = {
  moonPhase: MoonIcon,
  moonPhaseDate: MoonIcon,
  moonrise: MoonIcon,
  moonset: MoonIcon,
  sunrise: SunriseIcon,
  sunset: SunsetIcon,
};

function shownValue({ key, type, value }: ProductRow): string {
  if (type === "datetime-local") return wallClockLabel(value, "full");
  if (type === "date") return wallDateLabel(value, "withinYear") || value;
  if (type === "time") return clock12(value, { afternoon: key === "sunset" });
  return value;
}

/** A part of the report: its name beside the text on wide screens, above it on phones. */
function Part({ children, heading, id }: ReportPart & { children: ReactNode }) {
  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="border-gm-border grid scroll-mt-40 gap-x-8 gap-y-1.5 border-b py-4 last:border-b-0 sm:grid-cols-[12rem_minmax(0,1fr)] sm:py-6 lg:scroll-mt-48"
      id={id}
    >
      <h2
        className="font-gm-heading text-gm-heading text-heading-sm leading-heading-sm font-bold"
        id={`${id}-heading`}
      >
        {heading}
      </h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function Rows({ rows }: { rows: readonly ProductRow[] }) {
  const [only] = rows;
  // One text under its own heading needs no second name.
  if (rows.length === 1 && only)
    return (
      <p className="text-body-base leading-body-base max-w-prose text-pretty break-words whitespace-pre-wrap">
        {shownValue(only)}
      </p>
    );
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-3">
      {rows.map((row) => {
        const Icon = SKY_ICONS[row.key];
        const isLong = row.type === "textarea" || row.value.length > 60;
        return (
          <div
            className={`flex gap-3 ${isLong ? "col-span-full max-w-prose" : ""}`}
            key={row.key}
          >
            {Icon && (
              <Icon
                aria-hidden="true"
                className="text-gm-sky-ink mt-0.5 size-5 shrink-0"
              />
            )}
            <div className="min-w-0">
              <dt className="text-body-sm leading-body-sm text-gm-text-secondary">
                {row.label.replace(DESK_HINT, "")}
              </dt>
              <dd
                className={`text-body-base leading-body-base break-words whitespace-pre-wrap tabular-nums ${isLong ? "" : "font-semibold"}`}
              >
                {shownValue(row)}
              </dd>
            </div>
          </div>
        );
      })}
    </dl>
  );
}

function Tides({ tides }: { tides: readonly ReportTide[] }) {
  return (
    <ol className="grid grid-cols-2 gap-x-4 gap-y-3 lg:grid-cols-3">
      {tides.map(({ height, isHigh, time }) => {
        const Icon = isHigh ? ArrowUpToLineIcon : ArrowDownToLineIcon;
        return (
          <li className="flex gap-3" key={time}>
            <Icon
              aria-hidden="true"
              className="text-gm-sky-ink mt-0.5 size-5 shrink-0"
            />
            <span className="flex flex-col">
              <span className="text-body-sm leading-body-sm text-gm-text-secondary">
                {isHigh ? "High tide" : "Low tide"}
              </span>
              <span className="text-body-base leading-body-base font-semibold tabular-nums">
                {clock12(time)}
                {height && ` · ${height} m`}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export interface ReportBodyPart extends ReportPart {
  node: ReactNode;
}

/**
 * The parts of an issued product in the order of the paper, every value as
 * issued. `shown` holds what the masthead says already.
 */
export function reportParts(
  content: ProductContent,
  shown: ReadonlySet<string>
): ReportBodyPart[] {
  // Imported warnings are a data list the page draws itself ("What to watch");
  // words the forecaster typed are shown here.
  const watched = content.values.advisories?.trim().startsWith("{") ?? false;
  const isLeft = (section: string, { key }: ProductRow) =>
    !shown.has(key) &&
    (section !== ISSUE_SECTION ||
      !(SAID_ELSEWHERE.has(key) || (watched && key === "advisories")));
  const parts = productSections(content)
    .map((section) => {
      const rows = section.rows.filter((row) => isLeft(section.heading, row));
      return {
        heading: PART_NAMES[section.heading] ?? section.heading,
        node: <Rows rows={rows} />,
        rows: rows.length,
      };
    })
    .filter((part) => part.rows > 0);
  const tides =
    content.kind === "marine-forecast" ? reportTides(content.values) : [];
  if (tides.length > 0) {
    const sky = parts.findIndex((part) => part.heading === "Sun and moon");
    parts.splice(sky < 0 ? parts.length : sky, 0, {
      heading: "Tides",
      node: <Tides tides={tides} />,
      rows: tides.length,
    });
  }
  return parts.map(({ heading, node }) => ({
    heading,
    id: `part-${heading.toLowerCase().replace(NOT_IN_ID, "-")}`,
    node,
  }));
}

/** An issued product as a report to read on the page. */
export function ReportBody({ parts }: { parts: readonly ReportBodyPart[] }) {
  return (
    <div>
      {parts.map(({ heading, id, node }) => (
        <Part heading={heading} id={id} key={id}>
          {node}
        </Part>
      ))}
    </div>
  );
}
