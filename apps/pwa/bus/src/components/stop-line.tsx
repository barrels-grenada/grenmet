import type { ReactNode } from "react";

// The line of stops: where the bus was, where it goes, and one big stop between.

const ITEM =
  "relative pb-4 pl-9 last:pb-0 before:absolute before:top-1.5 before:left-[5px] before:z-1 before:size-3.5 before:rounded-full before:border-3 before:content-[''] not-last:after:absolute not-last:after:top-3.5 not-last:after:-bottom-2.5 not-last:after:left-[10.5px] not-last:after:w-[3px] not-last:after:bg-pwa-rule not-last:after:content-['']";
const DOT = {
  ahead: "before:border-pwa-muted before:bg-pwa-background",
  here: "before:border-pwa-accent before:bg-pwa-accent pt-1 pb-5.5 before:top-2",
  past: "before:border-pwa-muted before:bg-pwa-muted text-pwa-muted",
} as const;

export function StopLine({ children }: { readonly children: ReactNode }) {
  return <ol>{children}</ol>;
}

export function StopRow({
  name,
  past = false,
  time,
}: {
  readonly name: string;
  readonly past?: boolean;
  readonly time?: string;
}) {
  return (
    <li className={`${ITEM} ${past ? DOT.past : DOT.ahead}`}>
      <p className="flex justify-between gap-3 text-lg leading-snug font-semibold">
        <span className="min-w-0 wrap-break-word">
          {name}
          {past ? <span className="sr-only">, passed</span> : null}
        </span>
        {time ? (
          <span className="shrink-0 whitespace-nowrap">{time}</span>
        ) : null}
      </p>
    </li>
  );
}

export function StopHere({
  children,
  detail,
  label,
  name,
}: {
  readonly children?: ReactNode;
  readonly detail?: string;
  readonly label: string;
  readonly name: string;
}) {
  return (
    <li aria-current="step" className={`${ITEM} ${DOT.here}`}>
      <p>{label}</p>
      <h1
        className="mt-0.5 mb-1.5 text-[2.375rem] leading-[1.08] font-bold tracking-tight wrap-break-word outline-none"
        tabIndex={-1}
      >
        {name}
      </h1>
      {detail ? (
        <p className="text-2xl leading-snug font-bold">{detail}</p>
      ) : null}
      {children}
    </li>
  );
}
