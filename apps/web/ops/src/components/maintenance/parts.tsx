import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { grenadaToday } from "@/lib/log-day";
import { loadMaintenance } from "@/lib/maintenance/data";
import type { ScheduleRead } from "@/lib/maintenance/schedule-state";
import {
  hasScheduleState,
  SCHEDULE_RELOAD,
} from "@/lib/maintenance/schedule-state";
import { shortDay } from "@/lib/report-format";

export interface PageProps {
  params: Promise<{ org: string }>;
  searchParams: Promise<{
    page?: string;
    q?: string;
    asset?: string;
    show?: string;
    schedulePage?: string;
    assetsPage?: string;
    templatesPage?: string;
    confirm?: string;
  }>;
}
export interface RecordProps extends Omit<PageProps, "params"> {
  params: Promise<{ org: string; id: string }>;
}

const PAGE = /^[1-9]\d{0,3}$/u;
export const pageNumber = (value?: string) =>
  PAGE.test(value ?? "") ? Number(value) : 1;

export function MaintenanceFrame<T>({
  org,
  path,
  title,
  keys,
  read,
  children,
  showHeading = true,
}: {
  showHeading?: boolean;
  org: string;
  path: string;
  title: string;
  keys: string[];
  read: Parameters<typeof loadMaintenance<T>>[3];
  children: (data: T) => React.ReactNode;
}) {
  return (
    <ReportFrame
      load={(token) => loadMaintenance(token, org, keys, read)}
      org={org}
      part="Work orders"
      path={path}
      title={title}
      what={title}
    >
      {(data) => (
        <>
          {showHeading ? (
            <h1 className="text-2xl font-semibold wrap-anywhere">{title}</h1>
          ) : null}
          {children(data)}
        </>
      )}
    </ReportFrame>
  );
}

export function SaveForm({
  back,
  action,
  label,
  once,
  children,
}: {
  back: string;
  action: string;
  label: string;
  once?: string;
  children: React.ReactNode;
}) {
  return (
    <KeptForm
      action={action}
      className="max-w-xl space-y-3"
      comesBack={Boolean(once)}
      once={once}
    >
      {children}
      <div className="flex flex-wrap gap-2">
        <button className={BUTTON} type="submit">
          {label}
        </button>
        <a className={LINK} href={back}>
          Cancel
        </a>
      </div>
    </KeptForm>
  );
}

export function TextField({
  label,
  name,
  maxLength,
  value,
}: {
  label: string;
  once?: string;
  name: string;
  maxLength: number;
  value?: string;
}) {
  return (
    <label className="block">
      {label}
      <input
        className={FIELD}
        defaultValue={value}
        maxLength={maxLength}
        name={name}
        required
      />
    </label>
  );
}

export const assetState = (inService = true) =>
  inService ? "In service" : "Retired";

export function ScheduleOrderNote() {
  return <p>Orders already created are listed under Work orders.</p>;
}

export function scheduleState(
  schedule: ScheduleRead,
  inService?: boolean,
  today = grenadaToday()
) {
  if (!hasScheduleState(schedule)) return SCHEDULE_RELOAD;
  if (schedule.ended) return "Ended";
  if (!schedule.active) return "Paused";
  if (inService === false) return "Asset retired";
  if (schedule.next_due < today) {
    return "Next order overdue";
  }
  return schedule.next_due === today
    ? "Next order due today"
    : "Next order due later";
}

export function ScheduleDates({ schedule }: { schedule: ScheduleRead }) {
  if (!hasScheduleState(schedule)) return null;
  const interval =
    schedule.every === 1
      ? schedule.unit.slice(0, -1)
      : `${schedule.every} ${schedule.unit}`;
  return (
    <p>
      {schedule.ended ? "Next due when it ended" : "Next due"}{" "}
      <time dateTime={schedule.next_due}>{shortDay(schedule.next_due)}</time> ·
      Every {interval}
    </p>
  );
}
