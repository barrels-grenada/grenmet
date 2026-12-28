import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@barrelsgd/ui/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { StationSettings } from "./eregister-derived";
import { settingsPending } from "./eregister-derived";
import type {
  FieldColumn,
  RegisterColumn,
  RegisterGroup,
} from "./eregister-layout";
import { cellValue, TIME_MARKS } from "./eregister-layout";
import type { ReadingContext } from "./eregister-readings";
import { READINGS } from "./eregister-readings";

export const GRID_CELL = "border-border border-r last:border-r-0";
export const HEAD_ROW = "bg-muted/50 hover:bg-muted/50";

const GROUPS_AND_GAPS = /\S+|\s+/gu;
/** Longer than any coded group. Typed text without spaces may still break. */
const LONGEST_WHOLE_GROUP = 24;

/**
 * A coded report that wraps only between its groups. A browser may otherwise
 * break after a minus, and "-SHRA" then reads as "SHRA" on the next line. The
 * text itself stays as it is, so a copy is the same report.
 */
export function CodedReport({ text }: { text: string }) {
  return Array.from(text.matchAll(GROUPS_AND_GAPS), ({ 0: part, index }) =>
    part.trim() === "" || part.length > LONGEST_WHOLE_GROUP ? (
      part
    ) : (
      <span className="whitespace-nowrap" key={index}>
        {part}
      </span>
    )
  );
}

export function SectionCard({
  action,
  children,
  className,
  title,
}: {
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  title: React.ReactNode;
}) {
  return (
    <Card className={cn("gap-0 py-0", className)}>
      <CardHeader className="bg-muted/30 flex flex-row items-center justify-between gap-2 border-b px-3 py-2">
        <CardTitle className="text-xs font-semibold tracking-wide uppercase">
          {title}
        </CardTitle>
        {action}
      </CardHeader>
      <CardContent className="overflow-hidden rounded-b-xl p-0">
        {children}
      </CardContent>
    </Card>
  );
}

function columnWidth(column: RegisterColumn): string {
  if (column.kind === "fixed") return "w-8 min-w-8";
  if (column.wide) return "min-w-56";
  if (column.size === "md") return "w-16 min-w-16";
  if (column.signed?.role === "sign") return "w-10 min-w-10";
  return "w-12 min-w-12";
}

/**
 * A column name written upwards, like the paper register's headings. Long
 * names wrap into a second vertical line, so the header is only as tall as
 * the text needs.
 */
function VerticalName({
  children,
  muted = false,
}: {
  children: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <div className="flex flex-1 items-end justify-center pt-1 pb-1">
      <span
        className={cn(
          "text-label block max-h-24 rotate-180 text-center leading-tight whitespace-normal [writing-mode:vertical-rl]",
          muted ? "text-muted-foreground" : "text-foreground font-semibold"
        )}
      >
        {children}
      </span>
    </div>
  );
}

function RegisterReadingCell({
  label,
  text,
}: {
  label?: string;
  text: string | null | undefined;
}) {
  return (
    <TableCell
      aria-label={label}
      className="border-border bg-muted/30 text-caption text-muted-foreground h-6 border-r border-b px-0.5 text-center font-mono tabular-nums"
      title={text === null ? "Not a valid code" : undefined}
    >
      {text === null ? "—" : text}
    </TableCell>
  );
}

/**
 * One register section as a table, like the top part of the paper register: a
 * banner, each column headed by its name (written upwards), its WMO code and
 * its paper column number, then two layers of cells. The upper layer is a
 * plain reading calculated from the code (or an entry such as Gust or Wet
 * Bulb); the lower layer is the coded entry. Indicator digits sit in the lower
 * layer. `renderValue` swaps the read-only text for an input.
 */
export function RegisterTable({
  context,
  renderValue,
  section,
  values,
}: {
  /** Station settings the QFE, QNH and corrections readings need. */
  context?: ReadingContext;
  renderValue?: (
    column: FieldColumn,
    layer: "upper" | "lower"
  ) => React.ReactNode;
  section: RegisterGroup;
  values: Record<string, string>;
}) {
  const tableRef = useRef<HTMLTableElement>(null);
  const hasMoreRef = useRef(false);
  const [hasMore, setHasMore] = useState(false);

  // Whether columns lie out of sight on the right: a phone shows 8 of the 29.
  useEffect(() => {
    const table = tableRef.current;
    const area = table?.closest<HTMLElement>('[data-slot="table-container"]');
    if (!(table && area)) return;

    const measure = () => {
      const more =
        area.scrollWidth - area.clientWidth > Math.ceil(area.scrollLeft);
      if (hasMoreRef.current !== more) {
        hasMoreRef.current = more;
        setHasMore(more);
      }
    };

    measure();
    area.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(table);
    return () => {
      area.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);

  const cellClass =
    "border-border border-r text-center font-medium font-mono text-body-sm tabular-nums";
  return (
    <Card className="w-fit max-w-full gap-0 overflow-hidden py-0">
      <CardContent className="relative overflow-x-auto p-0">
        {/* Only the read-only table is a tab stop: the fields of an entry already are. */}
        <Table
          className="w-max border-collapse"
          ref={tableRef}
          scrollLabel={renderValue ? undefined : section.title}
        >
          <TableHeader>
            <TableRow className="bg-muted/30 hover:bg-muted/30">
              <TableHead
                className="border-border h-8 border-b px-3 text-xs font-semibold tracking-wide uppercase"
                colSpan={section.columns.length}
              >
                {section.title}
              </TableHead>
            </TableRow>
            {/* Column names, written upwards; two-layer columns name both layers. */}
            <TableRow className="bg-muted/40 hover:bg-muted/40 align-bottom">
              {section.columns.map((column) =>
                column.kind === "fixed" ? (
                  <TableHead
                    className={cn(
                      "border-border h-auto border-r p-0 align-bottom",
                      columnWidth(column)
                    )}
                    key={column.id}
                  >
                    <div className="flex h-full flex-col">
                      <VerticalName muted>Indicator</VerticalName>
                    </div>
                  </TableHead>
                ) : (
                  <TableHead
                    className={cn(
                      "border-border h-auto border-r p-0 align-bottom",
                      columnWidth(column)
                    )}
                    key={column.id}
                  >
                    <div className="flex h-full flex-col">
                      {column.upperLabel || column.lowerReadingLabel ? (
                        <>
                          <div className="border-border flex flex-1 flex-col border-b">
                            <VerticalName>
                              {column.lowerReadingLabel
                                ? column.label
                                : column.upperLabel}
                            </VerticalName>
                          </div>
                          <VerticalName>
                            {column.lowerReadingLabel ?? column.label}
                          </VerticalName>
                        </>
                      ) : (
                        <VerticalName>{column.label}</VerticalName>
                      )}
                    </div>
                  </TableHead>
                )
              )}
            </TableRow>
            {/* WMO codes, each in its own cell. */}
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {section.columns.map((column) =>
                column.kind === "fixed" ? (
                  <TableHead
                    className="border-border h-9 border-t border-r p-0"
                    key={column.id}
                  />
                ) : (
                  <TableHead
                    className="border-border text-muted-foreground h-9 border-t border-r px-0.5 text-center font-mono text-[10px] leading-tight font-normal break-all whitespace-normal"
                    key={column.id}
                  >
                    {column.code}
                  </TableHead>
                )
              )}
            </TableRow>
            {/* Paper column numbers. */}
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {section.columns.map((column) => (
                <TableHead
                  className="border-border text-muted-foreground h-6 border-t border-r p-0 text-center font-mono text-[10px] font-normal"
                  key={column.kind === "fixed" ? column.id : column.id}
                >
                  {column.no ?? ""}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Upper layer: observed entries and plain readings. */}
            <TableRow className="hover:bg-transparent">
              {section.columns.map((column) => {
                if (column.kind === "fixed") {
                  // Indicator digits sit in the lower layer only.
                  return (
                    <TableCell
                      className="border-border h-6 border-r p-0"
                      key={column.id}
                    />
                  );
                }
                const upper = column.upper;
                if (upper || column.lowerReadingLabel) {
                  const value = values[upper?.key ?? column.key];
                  const fallback =
                    upper?.fallback && !value
                      ? READINGS[column.key]?.(values, context)
                      : undefined;
                  return (
                    <TableCell
                      aria-label={
                        renderValue ? undefined : (upper?.label ?? column.label)
                      }
                      className={cn(
                        "h-9",
                        cellClass,
                        renderValue ? "p-0" : "px-1"
                      )}
                      key={column.id}
                    >
                      {renderValue
                        ? renderValue(column, upper ? "upper" : "lower")
                        : value || fallback || ""}
                    </TableCell>
                  );
                }
                const reading =
                  column.signed?.role === "sign"
                    ? undefined
                    : READINGS[column.key];
                return (
                  <RegisterReadingCell
                    key={column.id}
                    text={reading?.(values, context)}
                  />
                );
              })}
            </TableRow>
            {/* Lower layer: coded entries and the barometer correction. */}
            <TableRow className="hover:bg-transparent">
              {section.columns.map((column) => {
                if (column.kind === "fixed") {
                  return (
                    <TableCell
                      className="border-border bg-muted text-body-sm text-muted-foreground h-9 border-r px-0 text-center font-mono font-semibold"
                      key={column.id}
                    >
                      {column.text}
                    </TableCell>
                  );
                }
                if (column.lowerReadingLabel) {
                  return (
                    <RegisterReadingCell
                      key={column.id}
                      label={column.lowerReadingLabel}
                      text={READINGS[column.key]?.(values, context)}
                    />
                  );
                }
                return (
                  <TableCell
                    aria-label={renderValue ? undefined : column.label}
                    className={cn(
                      "h-9",
                      cellClass,
                      renderValue ? "p-0" : "px-0.5"
                    )}
                    key={column.id}
                  >
                    {renderValue
                      ? renderValue(column, "lower")
                      : cellValue(column, values) || "—"}
                  </TableCell>
                );
              })}
            </TableRow>
          </TableBody>
        </Table>
        {hasMore && (
          <span
            aria-hidden="true"
            className="text-caption text-foreground max-[359px]:bg-card pointer-events-none absolute top-0 right-0 flex h-7 items-center pr-3 pl-1 whitespace-pre"
            data-slot="scroll-hint"
          >
            {/* The arrow alone on the narrowest phones: the title needs the room. */}
            <span className="max-[389px]:hidden">More </span>→
          </span>
        )}
      </CardContent>
    </Card>
  );
}

export function SummaryHead({
  icon: Icon,
  label,
  unit,
}: {
  icon: LucideIcon;
  label: string;
  unit: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon className="text-muted-foreground size-3.5" />
      <span>{label}</span>
      <span className="text-muted-foreground text-xs font-normal">{unit}</span>
    </span>
  );
}

/** The TIME MARKS line of the paper register; `renderInput` swaps text for inputs. */
export function TimeMarks({
  renderInput,
  values,
}: {
  renderInput?: (key: string, label: string) => React.ReactNode;
  values: Record<string, string>;
}) {
  return (
    <SectionCard className="w-fit max-w-full" title="TIME MARKS">
      <dl className="flex flex-wrap gap-x-6 gap-y-3 p-4 text-sm">
        {TIME_MARKS.map((mark) => (
          <div className="flex flex-col gap-1" key={mark.key}>
            <dt className="text-muted-foreground text-xs">{mark.label}</dt>
            <dd className="font-mono font-medium tabular-nums">
              {renderInput
                ? renderInput(mark.key, mark.label)
                : values[mark.key] || "—"}
            </dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}

const AMOUNT_NAMES: [keyof StationSettings, string][] = [
  ["totalCorrectionHpa", "the total barometer correction"],
  ["qfeOffsetHpa", "the QFE amount"],
  ["seaLevelOffsetHpa", "the sea level amount"],
  ["qnhOffsetHpa", "the QNH amount"],
];

/**
 * Says why pressures show a dash when a station's amounts are missing. Not
 * shown while the settings load, nor for a station whose amounts are all set
 * (78958 holds the owner-confirmed amounts).
 */
export function PendingSettingsNote({
  settings,
}: {
  settings: StationSettings | null | undefined;
}) {
  if (!(settings && settingsPending(settings))) return null;
  const missing = AMOUNT_NAMES.filter(([key]) => settings[key] === null).map(
    ([, name]) => name
  );
  return (
    <p
      className="border-border border-l-warning bg-card text-muted-foreground rounded-md border border-l-4 px-3 py-2 text-xs"
      data-testid="pending-settings-note"
    >
      Station pressure, sea level pressure, QFE and QNH are worked out from the
      barometer as read with this station's fixed amounts. Pending:{" "}
      {missing.join(", ")}. Until they are entered those cells show a dash.
    </p>
  );
}
