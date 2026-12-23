"use client";
import type { HrDashboardPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@barrelsgd/ui/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@barrelsgd/ui/components/ui/dropdown-menu";
import { cn } from "@barrelsgd/ui/lib/utils";
import { format, parseISO } from "date-fns";
import { ChevronDown, Clock } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useState } from "react";
import type {
  MyRequest,
  NewRequestItem,
  PersonIn,
  PersonOut,
  RequestState,
} from "./dashboard-data";
import { dashboardData, newRequestItems } from "./dashboard-data";

const requestState: Record<
  RequestState,
  {
    label: string;
    variant:
      | "light-warning"
      | "light-info"
      | "light-success"
      | "light-error"
      | "solid-warning";
  }
> = {
  pending: { label: "Pending", variant: "light-warning" },
  review: { label: "In review", variant: "light-info" },
  approved: { label: "Approved", variant: "light-success" },
  draft: { label: "Draft", variant: "light-info" },
  returned: { label: "Returned", variant: "solid-warning" },
  rejected: { label: "Rejected", variant: "light-error" },
  cancelled: { label: "Cancelled", variant: "light-info" },
};

const PROGRESS_STEPS = [0, 1, 2] as const;

function initialsOf(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

function Initials({ name }: { name: string }) {
  return (
    <div className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium">
      {initialsOf(name)}
    </div>
  );
}

function SectionCard({
  action,
  children,
  title,
}: {
  action?: React.ReactNode;
  children: React.ReactNode;
  title: React.ReactNode;
}) {
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b py-3.5">
        <CardTitle className="text-base">{title}</CardTitle>
        {action}
      </CardHeader>
      <CardContent className="p-0">{children}</CardContent>
    </Card>
  );
}

function GlanceCard({
  children,
  title,
}: {
  children: React.ReactNode;
  title: string;
}) {
  return (
    <Card className="gap-3 py-5">
      <CardHeader className="py-0">
        <CardTitle className="text-muted-foreground text-sm font-medium">
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">{children}</CardContent>
    </Card>
  );
}

function GlanceLink({ href, children }: { href: string; children: string }) {
  return (
    <Link
      className="text-primary text-sm font-medium hover:underline"
      href={href as Route}
    >
      {children}
    </Link>
  );
}

function NextShift({ data }: { data: HrDashboardPublic }) {
  return (
    <GlanceCard title="Your next shift">
      <p className="text-xl font-semibold">
        {data.next_shift ?? "Not scheduled"}
      </p>
      <GlanceLink href="/roster">View roster</GlanceLink>
    </GlanceCard>
  );
}

function VacationLeave({ data }: { data: HrDashboardPublic }) {
  const balance = data.vacation_balance;
  const hasBalance = balance !== null && balance !== undefined;
  return (
    <GlanceCard title="Vacation leave">
      <p className="flex items-baseline gap-1.5">
        <span
          className={
            hasBalance
              ? "text-4xl font-semibold tracking-tight tabular-nums"
              : "text-xl font-semibold"
          }
        >
          {hasBalance ? balance : "Not recorded"}
        </span>
        {hasBalance ? (
          <span className="text-muted-foreground">days left</span>
        ) : null}
      </p>
      {hasBalance ? null : (
        <p className="text-muted-foreground text-sm">
          No leave balance is on the ledger yet. HR records it, so ask your HR
          administrator to add it.
        </p>
      )}
      <GlanceLink href="/hr/leave">Request leave</GlanceLink>
    </GlanceCard>
  );
}

function Progress({ step }: { step: MyRequest["step"] }) {
  if (step === 0) {
    return null;
  }
  return (
    <ol aria-label={`Step ${step} of 3`} className="m-0 flex gap-1 p-0">
      {PROGRESS_STEPS.map((index) => (
        <li
          className={cn(
            "h-1 w-7 list-none rounded-full",
            index < step ? "bg-primary" : "bg-muted"
          )}
          key={index}
        />
      ))}
    </ol>
  );
}

function MyRequestsList({ requests }: { requests: MyRequest[] }) {
  if (requests.length === 0) {
    return (
      <p className="text-muted-foreground p-4 text-sm">
        You have no requests yet.
      </p>
    );
  }
  return (
    <ul className="divide-border divide-y">
      {requests.map((request) => {
        const state = requestState[request.state];
        return (
          <li
            className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4"
            key={request.id}
          >
            <div className="min-w-48 flex-1">
              <div className="truncate text-sm font-medium">
                {request.title}
              </div>
              <div className="text-muted-foreground truncate text-xs">
                {request.meta}
              </div>
            </div>
            <Progress step={request.step} />
            <Badge variant={state.variant}>{state.label}</Badge>
          </li>
        );
      })}
    </ul>
  );
}

function TeamToday({
  onDuty,
  away,
}: {
  onDuty: PersonIn[];
  away: PersonOut[];
}) {
  const [side, setSide] = useState<"in" | "out">("in");
  const rows =
    side === "in"
      ? onDuty.map((p) => ({ id: p.id, name: p.name, note: p.shift }))
      : away.map((p) => ({ id: p.id, name: p.name, note: p.note }));
  return (
    <SectionCard
      action={
        <span className="text-muted-foreground text-sm">
          {onDuty.length} on duty
        </span>
      }
      title="Team today"
    >
      <fieldset
        aria-label="Show who is on duty or away"
        className="m-0 flex gap-1 border-b px-5 py-2.5"
      >
        {(
          [
            ["in", "On duty"],
            ["out", "Away"],
          ] as const
        ).map(([id, label]) => (
          <button
            aria-pressed={side === id}
            className={cn(
              "rounded-full px-3 py-1 text-xs font-medium transition-colors",
              side === id
                ? "bg-muted text-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
            key={id}
            onClick={() => setSide(id)}
            type="button"
          >
            {label}
          </button>
        ))}
      </fieldset>
      {rows.length === 0 ? (
        <p className="text-muted-foreground p-4 text-sm">
          {side === "in"
            ? "No published work shifts for today."
            : "No published time away for today."}
        </p>
      ) : (
        <ul className="flex flex-col gap-3 p-5">
          {rows.map((row) => (
            <li className="flex items-center gap-2.5" key={row.id}>
              <Initials name={row.name} />
              <span className="flex-1 truncate text-sm">{row.name}</span>
              <span className="text-muted-foreground text-xs">{row.note}</span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function ApprovalsCallout({ count }: { count: number }) {
  return (
    <section className="bg-primary-soft flex flex-col gap-2 rounded-xl p-5">
      <h2 className="text-base font-semibold">
        {count === 0
          ? "Nothing needs your approval"
          : `${count} ${count === 1 ? "request needs" : "requests need"} your approval`}
      </h2>
      <Link
        className="text-primary text-sm font-semibold hover:underline"
        href="/hr/approvals"
      >
        Open approvals →
      </Link>
    </section>
  );
}

function OtherFormsItem({ item }: { item: NewRequestItem }) {
  const Icon = item.icon;
  return (
    <DropdownMenuItem
      className="items-start gap-3 px-2 py-2"
      render={<Link href={item.href as Route} />}
    >
      <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-md">
        <Icon className="size-4" />
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-sm leading-none font-medium">{item.title}</span>
        <span className="text-muted-foreground text-xs">
          {item.description}
        </span>
      </span>
    </DropdownMenuItem>
  );
}

/** Secondary launcher: the timesheet, used every shift, has its own button. */
function OtherFormsMenu() {
  const requests = newRequestItems.filter((item) => item.group === "request");
  const records = newRequestItems.filter(
    (item) => item.group === "record" && item.id !== "timesheet"
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(buttonVariants({ size: "lg", variant: "outline" }))}
      >
        Other forms
        <ChevronDown className="opacity-70" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-muted-foreground text-xs">
            Requests
          </DropdownMenuLabel>
          {requests.map((item) => (
            <OtherFormsItem item={item} key={item.id} />
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="text-muted-foreground text-xs">
            Records
          </DropdownMenuLabel>
          {records.map((item) => (
            <OtherFormsItem item={item} key={item.id} />
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const OPEN_STATES: ReadonlySet<RequestState> = new Set<RequestState>([
  "draft",
  "pending",
  "returned",
  "review",
]);

/**
 * The daily HR page, in the order a person needs it: what waits on them, their own open
 * requests, the next shift, leave, then the team. One column on a phone keeps
 * that order.
 */
export function HrDashboard({ data }: { data: HrDashboardPublic }) {
  const { myRequests, onDutyToday, whosOut, pendingCount } =
    dashboardData(data);
  // Open requests first; the order within each half is the API's.
  const requests = [...myRequests].sort(
    (a, b) =>
      Number(OPEN_STATES.has(b.state)) - Number(OPEN_STATES.has(a.state))
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-muted-foreground text-sm">
            {format(parseISO(data.date), "EEEE, d MMMM")}
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            Human Resources
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <OtherFormsMenu />
          <Link
            className={cn(buttonVariants({ size: "lg" }))}
            href="/hr/timesheet"
          >
            <Clock />
            Timesheet
          </Link>
        </div>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_336px]">
        <div className="flex flex-col gap-4">
          {data.can_approve ? <ApprovalsCallout count={pendingCount} /> : null}
          <SectionCard
            action={
              <span className="text-muted-foreground text-sm">
                {data.open_requests === 1
                  ? "1 open request"
                  : `${data.open_requests} open requests`}
              </span>
            }
            title="Your requests"
          >
            <MyRequestsList requests={requests} />
          </SectionCard>
        </div>

        <aside className="flex flex-col gap-4">
          <NextShift data={data} />
          <VacationLeave data={data} />
          <TeamToday away={whosOut} onDuty={onDutyToday} />
        </aside>
      </div>
    </div>
  );
}
