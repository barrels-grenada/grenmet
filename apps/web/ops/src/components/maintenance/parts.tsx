import type { WorkOrderSchedulePublic } from "@barrelsgd/api-client";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { grenadaToday } from "@/lib/log-day";
import { loadMaintenance } from "@/lib/maintenance/data";

export interface PageProps {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ page?: string; q?: string; asset?: string }>;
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
}: {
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
          <h1 className="text-2xl font-semibold">{title}</h1>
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
  children,
}: {
  back: string;
  action: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <KeptForm action={action} className="max-w-xl">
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

export function scheduleState(
  schedule: WorkOrderSchedulePublic,
  inService?: boolean,
  today = grenadaToday()
) {
  if (!schedule.active) return "Paused";
  if (inService === false) return "Asset retired";
  if (schedule.next_due < today) {
    return schedule.asset_id && inService === undefined
      ? "Past due date · asset state unavailable"
      : "Overdue";
  }
  return schedule.next_due === today ? "Due today" : "Active";
}

export function ScheduleDates({
  schedule,
}: {
  schedule: WorkOrderSchedulePublic;
}) {
  const interval =
    schedule.every === 1
      ? schedule.unit.slice(0, -1)
      : `${schedule.every} ${schedule.unit}`;
  return (
    <p>
      Next due <time dateTime={schedule.next_due}>{schedule.next_due}</time> ·
      Every {interval}
    </p>
  );
}
