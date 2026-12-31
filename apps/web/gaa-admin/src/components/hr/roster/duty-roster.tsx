"use client";

import type {
  RosterAssignmentInput,
  RosterPeriodStatus,
  RosterRuleWarningsErrorPublic,
} from "@barrelsgd/api-client";
import {
  hrCheckPeriodRulesQueryKey,
  hrGetPeriodQueryKey,
  hrListPeriodsQueryKey,
  rosterPeriodStatus,
  useHrBulkAssignments,
  useHrCreatePeriod,
  useHrGetPeriod,
  useHrListDepartmentMembers,
  useHrListDepartments,
  useHrListPeriods,
  useHrListShiftCatalog,
  useHrPublishPeriod,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Printer,
  RotateCcw,
  Save,
  Send,
} from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { toast } from "sonner";
import { rosterLabel } from "@/lib/people";
import { reportError } from "@/lib/report-error";
import { hrApiErrorMessage } from "../api-error";
import { RosterRuleWarnings } from "./roster-rule-warnings";
import {
  buildAssignmentMap,
  buildCycleCodes,
  cellKey,
  findPeriodForMonth,
  groupByGrade,
  isoDate,
  legendLabel,
  markShiftRuns,
  monthRange,
  nextCode,
  periodAllows,
  workShiftCodes,
} from "./roster-utils";
import { ruleWarningsFrom } from "./rule-codes";
import { RuleOverrideDialog } from "./rule-override-dialog";

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];

/**
 * Work shifts are ink on the page background — no fill — so a 31-column month
 * stays calm; the time-of-day ramp (morning through night) is what separates
 * them. Absence is the exception that earns a fill, kept to a soft tint rather
 * than the saturated warning colours, which turned a month of leave into a
 * solid block. Off duty is the most common code by far, so it recedes furthest.
 */
const CODE_STYLE: Record<string, string> = {
  M: "text-gm-shift-morning",
  D: "text-gm-shift-day",
  E: "text-gm-shift-evening",
  N: "font-bold text-gm-navy",
  O: "font-normal text-muted-foreground/40",
  V: "bg-gm-risk-green/15 text-gm-text-primary",
  L: "bg-gm-risk-yellow/25 text-gm-text-primary",
  S: "bg-gm-risk-amber/20 text-gm-text-primary",
};

// Keyed by the generated enum, so a new backend status fails type-check here.
const STATUS_VARIANT: Record<
  RosterPeriodStatus,
  "default" | "secondary" | "outline"
> = {
  [rosterPeriodStatus.DRAFT]: "outline",
  [rosterPeriodStatus.PUBLISHED]: "default",
  [rosterPeriodStatus.CLOSED]: "secondary",
};

export function DutyRoster() {
  const queryClient = useQueryClient();
  const [monthDate, setMonthDate] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [departmentId, setDepartmentId] = useState<string>();
  // Phone and upright tablet: the day picked in the week view (ISO date); null means today.
  const [phoneDayIso, setPhoneDayIso] = useState<string | null>(null);
  const [pendingEdits, setPendingEdits] = useState<Record<string, string>>({});

  const departmentsQuery = useHrListDepartments();
  const departments = departmentsQuery.data?.data ?? [];
  const activeDepartmentId = departmentId ?? departments[0]?.id;

  const shiftsQuery = useHrListShiftCatalog({});
  const catalog = shiftsQuery.data?.data ?? [];
  const cycleCodes = useMemo(() => buildCycleCodes(catalog), [catalog]);
  const workCodes = useMemo(() => workShiftCodes(catalog), [catalog]);

  const membersQuery = useHrListDepartmentMembers(
    { path: { department_id: activeDepartmentId ?? "" } },
    { query: { enabled: Boolean(activeDepartmentId) } }
  );
  const members = membersQuery.data?.data ?? [];
  const memberGroups = useMemo(() => groupByGrade(members), [members]);
  const memberLabels = useMemo(
    () => new Map(members.map((m) => [m.user_id, rosterLabel(m)])),
    [members]
  );

  const periodsQuery = useHrListPeriods(
    { query: { department_id: activeDepartmentId ?? "" } },
    { query: { enabled: Boolean(activeDepartmentId) } }
  );
  const period = findPeriodForMonth(periodsQuery.data?.data ?? [], monthDate);

  const detailsQuery = useHrGetPeriod(
    { path: { period_id: period?.id ?? "" } },
    { query: { enabled: Boolean(period) } }
  );
  const serverAssignments = useMemo(
    () => buildAssignmentMap(detailsQuery.data?.assignments ?? []),
    [detailsQuery.data?.assignments]
  );
  const availabilityByCell = useMemo(
    () =>
      new Map(
        (detailsQuery.data?.assignments ?? []).map((assignment) => [
          cellKey(assignment.user_id, assignment.assignment_date),
          assignment.availability,
        ])
      ),
    [detailsQuery.data?.assignments]
  );

  const createPeriodMutation = useHrCreatePeriod();
  const bulkMutation = useHrBulkAssignments();
  const publishMutation = useHrPublishPeriod();
  // Rule warnings from a save or publish, waiting for a supervisor's reason.
  const [override, setOverride] = useState<{
    action: "save" | "publish";
    warnings: RosterRuleWarningsErrorPublic;
  } | null>(null);

  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => {
    const date = new Date(year, month, i + 1);
    return {
      day: i + 1,
      iso: isoDate(year, month, i + 1),
      weekday: WEEKDAY[date.getDay()],
      isSunday: date.getDay() === 0,
    };
  });
  // The printed roster breaks the month into Sunday-first week blocks; a spacer
  // column reproduces that gap. Every colSpan has to count those spacers too.
  const weekGaps = days.filter((d, i) => d.isSunday && i > 0).length;
  const totalColumns = daysInMonth + weekGaps + 1;

  // Sunday-first week blocks: block n holds the days from one Sunday to the next.
  // The phone view shows one block at a time; the desktop grid shows the month.
  const weekBlocks = days.reduce<number[]>((blocks, d, i) => {
    const previous = blocks[i - 1] ?? 0;
    blocks.push(d.isSunday && i > 0 ? previous + 1 : previous);
    return blocks;
  }, []);
  const blockCount = (weekBlocks.at(-1) ?? 0) + 1;
  const todayIso = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Grenada",
  }).format(new Date());
  const phoneIndex = Math.max(
    0,
    days.findIndex((d) => d.iso === (phoneDayIso ?? todayIso))
  );
  const phoneBlock = weekBlocks[phoneIndex] ?? 0;
  /** Below lg a whole month is too narrow to read: only the chosen week shows. */
  const phoneHidden = (index: number) =>
    weekBlocks[index] === phoneBlock
      ? undefined
      : "hidden lg:table-cell print:table-cell";
  function goToBlock(block: number) {
    const first = days.find((_, index) => weekBlocks[index] === block);
    if (first) setPhoneDayIso(first.iso);
  }
  const monthLabel = monthDate.toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
  });

  const editable = periodAllows(period, "edit");
  const pendingCount = Object.keys(pendingEdits).length;

  function shiftMonth(delta: number) {
    setMonthDate((d) => new Date(d.getFullYear(), d.getMonth() + delta, 1));
    setPendingEdits({});
  }

  function changeDepartment(id: string) {
    setDepartmentId(id);
    setPendingEdits({});
  }

  function cycle(userId: string, iso: string) {
    if (!editable) return;
    const key = cellKey(userId, iso);
    setPendingEdits((cur) => {
      const current = cur[key] ?? serverAssignments[key] ?? "";
      const next = nextCode(cycleCodes, current);
      if (next === serverAssignments[key]) {
        const { [key]: _dropped, ...rest } = cur;
        return rest;
      }
      return { ...cur, [key]: next };
    });
  }

  async function createPeriod() {
    if (!activeDepartmentId) return;
    const range = monthRange(monthDate);
    const readPeriodsAgain = () =>
      queryClient.invalidateQueries({
        queryKey: hrListPeriodsQueryKey({
          query: { department_id: activeDepartmentId },
        }),
      });
    try {
      await createPeriodMutation.mutateAsync({
        body: {
          department_id: activeDepartmentId,
          period_start: range.start,
          period_end: range.end,
        },
      });
    } catch (error) {
      reportError(error, "roster-create-period");
      toast.error(hrApiErrorMessage(error));
      // With no answer the period may have been made all the same.
      await readPeriodsAgain();
      return;
    }
    await readPeriodsAgain();
    toast.success(`Roster period created for ${monthLabel}`);
  }

  function handleFailure(
    error: unknown,
    action: "save" | "publish",
    area: string
  ): void {
    const warnings = ruleWarningsFrom(error);
    if (warnings) {
      setOverride({ action, warnings });
      return;
    }
    reportError(error, area);
    toast.error(hrApiErrorMessage(error));
  }

  async function save(reason?: string) {
    if (!period || pendingCount === 0) return;
    const assignments: RosterAssignmentInput[] = Object.entries(
      pendingEdits
    ).map(([key, shiftCode]) => {
      const [userId = "", date = ""] = key.split("|");
      return {
        user_id: userId,
        assignment_date: date,
        shift_code: shiftCode,
      };
    });
    try {
      await bulkMutation.mutateAsync({
        body: {
          roster_period_id: period.id,
          assignments,
          ...(reason ? { rule_override_reason: reason } : {}),
        },
      });
    } catch (error) {
      handleFailure(error, "save", "roster-save");
      return;
    }
    setOverride(null);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: hrGetPeriodQueryKey({
          path: { period_id: period.id },
        }),
      }),
      queryClient.invalidateQueries({
        queryKey: hrCheckPeriodRulesQueryKey({
          path: { period_id: period.id },
        }),
      }),
    ]);
    setPendingEdits({});
    toast.success(`Saved ${assignments.length} assignment(s)`);
  }

  async function publish(reason?: string) {
    if (!period) return;
    try {
      await publishMutation.mutateAsync({
        path: { period_id: period.id },
        body: reason ? { rule_override_reason: reason } : undefined,
      });
    } catch (error) {
      handleFailure(error, "publish", "roster-publish");
      return;
    }
    setOverride(null);
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: hrListPeriodsQueryKey({
          query: {
            department_id: activeDepartmentId ?? "",
          },
        }),
      }),
      queryClient.invalidateQueries({
        queryKey: hrGetPeriodQueryKey({
          path: { period_id: period.id },
        }),
      }),
    ]);
    toast.success(`${monthLabel} roster published`);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button
            aria-label="Previous month"
            onClick={() => shiftMonth(-1)}
            size="icon-sm"
            variant="outline"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-40 text-center text-lg font-medium">
            {monthLabel}
          </span>
          <Button
            aria-label="Next month"
            onClick={() => shiftMonth(1)}
            size="icon-sm"
            variant="outline"
          >
            <ChevronRight className="size-4" />
          </Button>
          {period ? (
            <Badge variant={STATUS_VARIANT[period.status] ?? "outline"}>
              {period.status}
            </Badge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {departments.length > 1 ? (
            <NativeSelect
              aria-label="Department"
              onChange={(event) => changeDepartment(event.target.value)}
              value={activeDepartmentId ?? ""}
            >
              {departments.map((dept) => (
                <option key={dept.id} value={dept.id}>
                  {dept.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <Button
            disabled={pendingCount === 0}
            onClick={() => setPendingEdits({})}
            size="sm"
            type="button"
            variant="outline"
          >
            <RotateCcw data-icon="inline-start" />
            Discard
          </Button>
          <Button
            disabled={!period || pendingCount === 0 || bulkMutation.isPending}
            onClick={() => save()}
            size="sm"
            type="button"
          >
            <Save data-icon="inline-start" />
            Save{pendingCount > 0 ? ` (${pendingCount})` : ""}
          </Button>
          {periodAllows(period, "publish") ? (
            <Dialog>
              <DialogTrigger
                render={
                  <Button
                    disabled={pendingCount > 0 || publishMutation.isPending}
                    size="sm"
                    type="button"
                    variant="outline"
                  />
                }
              >
                <Send data-icon="inline-start" />
                Publish
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Publish {monthLabel} roster?</DialogTitle>
                  <DialogDescription>
                    Publishing snapshots the roster as the signed plan of
                    record. Staff schedules become official; later changes are
                    tracked as amendments.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose render={<Button variant="outline" />}>
                    Cancel
                  </DialogClose>
                  <DialogClose render={<Button onClick={() => publish()} />}>
                    Publish
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          ) : null}
          <Button
            onClick={() => window.print()}
            size="sm"
            type="button"
            variant="outline"
          >
            <Printer data-icon="inline-start" />
            Print
          </Button>
        </div>
      </div>

      <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span>
          * Approved absence or leave; the scheduled shift remains shown.
        </span>
        {catalog.map((shift) => (
          <span className="flex items-center gap-1.5" key={shift.code}>
            <span
              className={cn(
                "inline-flex size-4 items-center justify-center rounded-sm text-[10px] font-medium",
                CODE_STYLE[shift.code] ?? "bg-muted text-muted-foreground"
              )}
            >
              {shift.code}
            </span>
            {legendLabel(shift)}
          </span>
        ))}
        {editable ? (
          <span className="text-muted-foreground/70">
            Click a cell to cycle shifts, then Save.
          </span>
        ) : null}
      </div>

      {period ? (
        <RosterRuleWarnings labels={memberLabels} periodId={period.id} />
      ) : null}

      <RuleOverrideDialog
        busy={bulkMutation.isPending || publishMutation.isPending}
        labels={memberLabels}
        onCancel={() => setOverride(null)}
        onConfirm={(reason) =>
          override?.action === "publish" ? publish(reason) : save(reason)
        }
        warnings={override?.warnings ?? null}
      />

      {period ? null : (
        <div className="flex items-center justify-between rounded-xl border border-dashed px-4 py-3 text-sm">
          <span className="text-muted-foreground">
            {activeDepartmentId || departmentsQuery.isLoading
              ? `No roster period exists for ${monthLabel}.`
              : "No departments are configured — an HR department with staff must exist before a roster can be created."}
          </span>
          <Button
            disabled={!activeDepartmentId || createPeriodMutation.isPending}
            onClick={createPeriod}
            size="sm"
            type="button"
          >
            <CalendarPlus data-icon="inline-start" />
            Create period
          </Button>
        </div>
      )}

      <div className="grid gap-2 lg:hidden print:hidden">
        <div className="flex items-center justify-between gap-2">
          <Button
            className="min-h-11"
            disabled={phoneBlock === 0}
            onClick={() => goToBlock(phoneBlock - 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            Previous week
          </Button>
          <span className="text-muted-foreground text-sm tabular-nums">
            Week {phoneBlock + 1} of {blockCount}
          </span>
          <Button
            className="min-h-11"
            disabled={phoneBlock >= blockCount - 1}
            onClick={() => goToBlock(phoneBlock + 1)}
            size="sm"
            type="button"
            variant="outline"
          >
            Next week
          </Button>
        </div>
        <fieldset
          aria-label="Choose a day"
          className="m-0 grid min-w-0 grid-cols-7 gap-1 border-0 p-0"
        >
          {days.map((d, index) =>
            weekBlocks[index] === phoneBlock ? (
              <Button
                aria-label={`${d.weekday} ${d.day}`}
                aria-pressed={index === phoneIndex}
                className="min-h-11 flex-col px-0 text-xs"
                key={d.iso}
                onClick={() => setPhoneDayIso(d.iso)}
                size="sm"
                type="button"
                variant={index === phoneIndex ? "default" : "outline"}
              >
                <span aria-hidden="true">{d.weekday}</span>
                <span aria-hidden="true" className="font-semibold">
                  {d.day}
                </span>
              </Button>
            ) : null
          )}
        </fieldset>
      </div>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full border-collapse text-center text-xs print:table-fixed">
          <thead className="bg-muted/50">
            <tr>
              <th
                className="border-border bg-muted/50 sticky left-0 z-10 w-40 border-r px-2 py-1.5 text-left font-semibold print:w-28"
                rowSpan={2}
              >
                Name
              </th>
              {days.map((d, i) => (
                <Fragment key={`wk-${d.day}`}>
                  {d.isSunday && i > 0 ? (
                    <td
                      aria-hidden="true"
                      className="bg-background hidden w-2 lg:table-cell print:table-cell"
                    />
                  ) : null}
                  <th
                    className={cn(
                      "border-border w-7 min-w-6 border-l py-0.5 font-medium print:w-auto print:min-w-0",
                      d.isSunday && "text-destructive",
                      phoneHidden(i)
                    )}
                  >
                    {d.weekday}
                  </th>
                </Fragment>
              ))}
            </tr>
            <tr>
              {days.map((d, i) => (
                <Fragment key={`day-${d.day}`}>
                  {d.isSunday && i > 0 ? (
                    <td
                      aria-hidden="true"
                      className="bg-background hidden w-2 lg:table-cell print:table-cell"
                    />
                  ) : null}
                  <th
                    className={cn(
                      "border-border border-t border-l py-0.5 font-semibold",
                      d.isSunday && "text-destructive",
                      phoneHidden(i)
                    )}
                  >
                    {d.day}
                  </th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {memberGroups.map((group) => (
              <Fragment key={group.key || "ungraded"}>
                {group.label ? (
                  <tr className="border-border border-t">
                    <th
                      className="bg-muted/40 text-muted-foreground sticky left-0 z-10 px-2 py-1 text-left text-[11px] font-semibold tracking-wide uppercase"
                      colSpan={totalColumns}
                      scope="colgroup"
                    >
                      {group.label}
                    </th>
                  </tr>
                ) : null}
                {group.members.map((member) => {
                  const rowCodes = days.map(
                    (d) =>
                      pendingEdits[cellKey(member.user_id, d.iso)] ??
                      serverAssignments[cellKey(member.user_id, d.iso)] ??
                      ""
                  );
                  const runMarks = markShiftRuns(rowCodes, workCodes);
                  return (
                    <tr className="border-border border-t" key={member.user_id}>
                      <td className="border-border bg-background sticky left-0 z-10 border-r px-2 py-1 text-left font-medium">
                        {rosterLabel(member)}
                      </td>
                      {days.map((d, i) => {
                        const key = cellKey(member.user_id, d.iso);
                        const code = rowCodes[i];
                        const isPending = key in pendingEdits;
                        const availability = isPending
                          ? undefined
                          : availabilityByCell.get(key);
                        const exception = (
                          {
                            ABSENT: "Approved absence",
                            PARTIAL_ABSENCE: "Approved partial absence",
                            LEAVE: "Approved leave",
                          } as Record<string, string>
                        )[availability ?? ""];
                        return (
                          <Fragment key={`${member.user_id}-${d.day}`}>
                            {d.isSunday && i > 0 ? (
                              <td
                                aria-hidden="true"
                                className="bg-background hidden lg:table-cell print:table-cell"
                              />
                            ) : null}
                            <td
                              className={cn(
                                "border-border border-l p-0",
                                phoneHidden(i)
                              )}
                            >
                              <button
                                // Every cell names its person, day and duty, so an
                                // empty cell is never just "button".
                                aria-label={[
                                  member.full_name || rosterLabel(member),
                                  d.iso,
                                  code ? `scheduled ${code}` : "not scheduled",
                                  exception,
                                ]
                                  .filter(Boolean)
                                  .join(", ")}
                                className={cn(
                                  "hover:bg-muted focus-visible:ring-ring h-6 w-full text-[11px] leading-none font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset",
                                  code && CODE_STYLE[code],
                                  runMarks[i] && "border-b-2 border-current",
                                  isPending && "ring-ring ring-1 ring-inset",
                                  !editable && "cursor-default",
                                  exception && "text-destructive"
                                )}
                                disabled={!editable}
                                onClick={() => cycle(member.user_id, d.iso)}
                                title={
                                  exception
                                    ? `Scheduled ${code} · ${exception}`
                                    : undefined
                                }
                                type="button"
                              >
                                {code}
                                {exception ? "*" : ""}
                              </button>
                            </td>
                          </Fragment>
                        );
                      })}
                    </tr>
                  );
                })}
              </Fragment>
            ))}
            {members.length === 0 && !membersQuery.isLoading ? (
              <tr>
                <td
                  className="text-muted-foreground px-2 py-6"
                  colSpan={totalColumns}
                >
                  No active members in this department.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}
