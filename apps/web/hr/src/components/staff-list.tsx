"use client";

import type {
  DepartmentSetup,
  GradeSetup,
  StaffSetup,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { cn } from "@barrelsgd/ui/lib/utils";
import { ChevronDown, ChevronRight, ListFilter, Search } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import {
  memo,
  useCallback,
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { StaffStatusMember } from "@/components/staff-status";
import { getStaffStatus, StaffStatusLabel } from "@/components/staff-status";

type StaffDirectoryMember = StaffStatusMember &
  Pick<StaffSetup, "email" | "number" | "user_id">;

interface Filters {
  attentionOnly: boolean;
  department: string;
  query: string;
}
const EMPTY_FILTERS: Filters = {
  query: "",
  attentionOnly: false,
  department: "",
};

// A same-tab return from a record restores the list. Keep the search in memory
// only and scope the snapshot to the account and organisation that opened it.
let returnToList:
  | { scope: string; filters: Filters; scrollY: number; href: string }
  | undefined;

function indexStaff(
  staff: StaffDirectoryMember[],
  departments: DepartmentSetup[],
  grades: GradeSetup[],
  today: string
) {
  const departmentNames = new Map(
    departments.map(({ id, name }) => [id, name])
  );
  const gradeNames = new Map(grades.map(({ id, label }) => [id, label]));
  return staff.map((member) => ({
    member,
    department: departmentNames.get(member.department_id),
    grade: gradeNames.get(member.grade_id),
    status: getStaffStatus(member, today),
    search: [
      member.name,
      member.employee_number,
      member.number,
      member.email,
    ].map((value) => (value ?? "").toLowerCase()),
  }));
}

type StaffRow = ReturnType<typeof indexStaff>[number];

export function StaffList({
  account,
  addStaff,
  departments,
  grades,
  orgSlug,
  record,
  selectedId,
  staff,
  today,
}: {
  account: string;
  addStaff?: ReactNode;
  departments: DepartmentSetup[];
  grades: GradeSetup[];
  orgSlug: string;
  record?: ReactNode;
  selectedId?: string;
  staff: StaffDirectoryMember[];
  today: string;
}) {
  const base = `/${orgSlug}/staff`;
  const scope = `${account}:${base}`;
  const [restore] = useState(() =>
    returnToList?.scope === scope ? returnToList : undefined
  );
  const [filters, setFilters] = useState(restore?.filters ?? EMPTY_FILTERS);
  const { attentionOnly, query } = filters;
  const department = departments.some(({ id }) => id === filters.department)
    ? filters.department
    : "";
  const deferredQuery = useDeferredValue(query);
  const router = useRouter();
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!restore) return;
    returnToList = undefined;
    // Wait for the destination's layout and Next's navigation scroll handling.
    const frame = window.requestAnimationFrame(() => {
      const link = Array.from(list.current?.querySelectorAll("a") ?? []).find(
        (row) => row.getAttribute("href") === restore.href
      );
      link?.focus({ preventScroll: true });
      window.scrollTo(0, restore.scrollY);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [restore]);

  const rows = useMemo(
    () => indexStaff(staff, departments, grades, today),
    [staff, departments, grades, today]
  );
  const matches = useMemo(() => {
    const term = deferredQuery.trim().toLowerCase();
    return rows.filter(
      (row) =>
        (!department || row.member.department_id === department) &&
        (!term || row.search.some((field) => field.includes(term)))
    );
  }, [rows, department, deferredQuery]);
  const attention = useMemo(
    () => matches.filter((row) => row.status?.kind === "attention"),
    [matches]
  );
  const visible = attentionOnly ? attention : matches;
  const selectionVisible = visible.some(
    (row) => row.member.user_id === selectedId
  );
  const currentFilters = useRef(filters);
  // Keep row props stable while urgent input changes and the deferred list catches up.
  useLayoutEffect(() => {
    currentFilters.current = filters;
  }, [filters]);

  const openRecord = useCallback(
    (userId: string, event: { preventDefault: () => void }) => {
      if (window.matchMedia("(min-width: 48rem)").matches) {
        event.preventDefault();
        router.replace(
          `${base}?record=${encodeURIComponent(userId)}` as Route,
          {
            scroll: false,
          }
        );
        return;
      }
      returnToList = {
        scope,
        filters: currentFilters.current,
        scrollY: window.scrollY,
        href: `${base}/${userId}`,
      };
    },
    [base, router, scope]
  );

  return (
    <div data-content-padding="false" data-hr-staff-directory>
      <header className="relative grid items-center gap-3 px-4 py-4 md:px-6 min-[68.75rem]:grid-cols-[auto_minmax(0,28rem)_1fr] min-[68.75rem]:gap-x-6">
        <div className="flex min-h-11 items-center gap-3 pe-14 md:pe-32 min-[68.75rem]:pe-0">
          <h1 className="text-2xl font-semibold tracking-tight">Staff</h1>
          <span
            aria-hidden="true"
            className="text-muted-foreground text-lg font-normal tabular-nums"
          >
            {staff.length}
          </span>
          <span className="sr-only">
            {staff.length === 1
              ? "1 staff record"
              : `${staff.length} staff records`}
          </span>
        </div>
        <div className="relative min-w-0">
          <Search
            aria-hidden="true"
            className="text-muted-foreground pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2"
          />
          <Input
            aria-label="Name, number or email"
            autoComplete="off"
            className="bg-background h-11 ps-9 text-base"
            onChange={(event) =>
              setFilters({ ...filters, query: event.target.value })
            }
            placeholder="Name, number or email"
            type="search"
            value={query}
          />
        </div>
        <fieldset className="flex min-w-0 flex-wrap items-center gap-2 min-[68.75rem]:col-span-full">
          <legend className="sr-only">Staff filters</legend>
          <Button
            aria-pressed={!attentionOnly}
            className="aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-secondary-foreground h-11"
            onClick={() => setFilters({ ...filters, attentionOnly: false })}
            type="button"
            variant="outline"
          >
            Everyone
          </Button>
          <Button
            aria-pressed={attentionOnly}
            className="aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-secondary-foreground h-11"
            onClick={() => setFilters({ ...filters, attentionOnly: true })}
            type="button"
            variant="outline"
          >
            Needs attention{" "}
            <span className="font-semibold tabular-nums">
              {attention.length}
            </span>
          </Button>
          {departments.length ? (
            <label className="relative inline-flex max-w-48 min-w-11 items-center">
              <ListFilter
                aria-hidden="true"
                className="pointer-events-none absolute start-3 size-4 md:hidden"
              />
              <ChevronDown
                aria-hidden="true"
                className="pointer-events-none absolute end-3 hidden size-4 md:block"
              />
              <select
                aria-label="Department"
                className={cn(
                  "focus-visible:outline-ring h-11 w-full cursor-pointer appearance-none rounded-lg border text-sm font-medium focus-visible:outline-2 md:py-0 md:ps-3 md:pe-9",
                  department
                    ? "border-primary bg-secondary text-secondary-foreground max-md:ps-9 max-md:pe-3"
                    : "border-input bg-background max-md:w-11 max-md:text-transparent"
                )}
                onChange={(event) =>
                  setFilters({ ...filters, department: event.target.value })
                }
                value={department}
              >
                <option className="bg-popover text-popover-foreground" value="">
                  Department
                </option>
                {departments.map(({ id, name }) => (
                  <option
                    className="bg-popover text-popover-foreground"
                    key={id}
                    value={id}
                  >
                    {name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </fieldset>
        {addStaff}
      </header>
      <div className="border-border grid min-w-0 border-t md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] min-[68.75rem]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0" ref={list}>
          <p aria-live="polite" className="sr-only">
            {visible.length === 1
              ? "1 matching staff record"
              : `${visible.length} matching staff records`}
          </p>
          {visible.length ? (
            <StaffRows
              base={base}
              openRecord={openRecord}
              rows={visible}
              selectedId={selectedId}
            />
          ) : (
            <div className="flex flex-col items-start gap-3 px-4 py-6 md:px-6">
              <p className="text-muted-foreground">
                {staff.length
                  ? "No staff found."
                  : "No staff records for this organisation yet."}
              </p>
              {staff.length ? (
                <Button
                  className="h-11"
                  onClick={() => setFilters(EMPTY_FILTERS)}
                  type="button"
                  variant="outline"
                >
                  Clear search and filters
                </Button>
              ) : null}
            </div>
          )}
        </div>
        <div className="border-border hidden min-w-0 border-s md:block">
          <div
            className="sticky top-[calc(var(--dashboard-header-height)+env(safe-area-inset-top))] max-h-[calc(100dvh-var(--dashboard-header-height)-env(safe-area-inset-top))] overflow-y-auto overscroll-y-contain px-4 py-5 lg:px-6"
            data-staff-record-pane
            key={selectedId}
          >
            {record ? <div hidden={!selectionVisible}>{record}</div> : null}
            {selectionVisible && record ? null : (
              <p className="text-muted-foreground text-sm">
                {visible.length ? "Select a staff member." : null}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const DESKTOP_CELL =
  "hidden px-2 py-2 align-middle text-sm min-[68.75rem]:table-cell";

const StaffRows = memo(function StaffRows({
  base,
  openRecord,
  rows,
  selectedId,
}: {
  base: string;
  openRecord: (userId: string, event: { preventDefault: () => void }) => void;
  rows: StaffRow[];
  selectedId?: string;
}) {
  return (
    <table aria-label="Staff" className="w-full min-w-0 table-fixed">
      <thead className="bg-muted/50 text-muted-foreground hidden text-left text-sm min-[68.75rem]:table-header-group">
        <tr>
          <th className="w-[30%] py-3 ps-4" scope="col">
            Name
          </th>
          <th className="w-[22%] px-2 py-3" scope="col">
            Department
          </th>
          <th className="w-[12%] px-2 py-3 whitespace-nowrap" scope="col">
            Grade
          </th>
          <th className="w-[12%] px-2 py-3 whitespace-nowrap" scope="col">
            Number
          </th>
          <th className="px-2 py-3" scope="col">
            Needs attention
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ member, department, grade, status }) => {
          const selected = member.user_id === selectedId;
          return (
            <tr
              className={cn(
                "hover:bg-muted/60 focus-within:bg-muted/60 border-border relative border-b",
                selected && "md:bg-secondary"
              )}
              key={member.user_id}
            >
              {/* The marker stays inside a cell: on the row it would count as a sixth column. */}
              <td
                className={cn(
                  selected &&
                    "md:before:bg-primary md:before:pointer-events-none md:before:absolute md:before:start-0 md:before:top-0 md:before:bottom-px md:before:w-1"
                )}
              >
                <Link
                  aria-current={selected ? "true" : undefined}
                  className="focus-visible:outline-ring flex min-h-12 items-center gap-2 py-2.5 ps-4 pe-3 focus-visible:outline-2 focus-visible:-outline-offset-2 min-[68.75rem]:after:absolute min-[68.75rem]:after:inset-0"
                  href={`${base}/${member.user_id}` as Route}
                  onNavigate={(event) => openRecord(member.user_id, event)}
                  prefetch={false}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span
                      className="font-semibold wrap-anywhere md:line-clamp-2 min-[68.75rem]:text-sm"
                      title={member.name}
                    >
                      {member.name}
                    </span>
                    {department ? (
                      <span className="text-muted-foreground text-sm wrap-break-word min-[68.75rem]:hidden">
                        {department}
                      </span>
                    ) : null}
                    <span className="hidden md:max-[68.75rem]:block">
                      <StaffStatusLabel status={status} />
                    </span>
                  </span>
                  <span className="md:hidden">
                    <StaffStatusLabel status={status} />
                  </span>
                  <ChevronRight
                    aria-hidden="true"
                    className="text-muted-foreground size-4 shrink-0 min-[68.75rem]:hidden"
                  />
                </Link>
              </td>
              <td className={cn(DESKTOP_CELL, "wrap-break-word")}>
                {department}
              </td>
              <td className={DESKTOP_CELL}>
                <span className="block truncate" title={grade}>
                  {grade}
                </span>
              </td>
              <td className={cn(DESKTOP_CELL, "tabular-nums")}>
                <span
                  className="block truncate"
                  title={member.employee_number || member.number}
                >
                  {member.employee_number || member.number}
                </span>
              </td>
              <td className={DESKTOP_CELL}>
                <StaffStatusLabel status={status} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
});
