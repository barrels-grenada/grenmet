import type { ReactNode, Ref } from "react";
import { timeParts } from "@/lib/clock";
import type { Way } from "@/lib/timetable";

// The small parts of every Bus screen (docs/design/bus.md): text from 16 px,
// controls from 48 px, one accent colour, and no state told by colour alone.

const PATHS = {
  back: "M15 5l-7 7 7 7",
  bus: "M6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 14.5v-8A2.5 2.5 0 0 1 6.5 4M4 11h16M8 17v3M16 17v3M8 14v.01M16 14v.01",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3.5 2",
  cross: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9 9l6 6M15 9l-6 6",
  down: "M6 9l6 6 6-6",
  phone:
    "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2",
  tick: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M8 12.5l2.7 2.7L16 9.5",
  warn: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v6M12 16.5v.01",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  small = false,
}: {
  readonly name: IconName;
  readonly small?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      className={`${small ? "size-5" : "size-6"} shrink-0 fill-none stroke-current`}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2.2"
      viewBox="0 0 24 24"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

const FOCUS =
  "focus-visible:outline-pwa-accent focus-visible:outline-3 focus-visible:outline-offset-2";
const PRESS =
  "transition-transform duration-100 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100";
const BUTTON = `${FOCUS} ${PRESS} flex w-full items-center justify-center gap-2.5 rounded-xl border-2 px-4 py-2 text-center leading-tight font-semibold disabled:opacity-60`;
const LOOK = {
  // The rider's one big button, under the thumb.
  main: "border-pwa-accent bg-pwa-accent text-pwa-on-accent min-h-19 text-2xl",
  primary:
    "border-pwa-accent bg-pwa-accent text-pwa-on-accent min-h-14 text-lg",
  secondary:
    "border-pwa-muted bg-pwa-background text-pwa-text min-h-14 text-lg",
} as const;

interface ButtonProps {
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly look?: keyof typeof LOOK;
  readonly onPress: () => void;
}

export function Button({
  children,
  disabled,
  label,
  look = "secondary",
  onPress,
}: ButtonProps) {
  return (
    <button
      aria-label={label}
      className={`${BUTTON} ${LOOK[look]}`}
      disabled={disabled}
      onClick={onPress}
      type="button"
    >
      {children}
    </button>
  );
}

/** The one big button of a driver's screen. It always sits in the same place. */
export function StepButton({
  children,
  detail,
  onPress,
}: {
  readonly children: ReactNode;
  readonly detail?: string;
  readonly onPress: () => void;
}) {
  return (
    <button
      className={`${FOCUS} ${PRESS} bg-pwa-accent text-pwa-on-accent flex min-h-26 w-full flex-col items-center justify-center gap-0.5 rounded-[18px] px-4 py-3 text-[1.75rem] leading-tight font-bold`}
      onClick={onPress}
      type="button"
    >
      <span>{children}</span>
      {detail ? <span className="text-lg font-semibold">{detail}</span> : null}
    </button>
  );
}

/** Calls the one number the API gives. Without a number there is no button. */
export function CallTransport({
  look = "secondary",
  phone,
}: {
  readonly look?: keyof typeof LOOK;
  readonly phone: string | null;
}) {
  if (phone === null || phone.trim() === "") {
    return null;
  }
  return (
    <a
      className={`${BUTTON} ${LOOK[look]}`}
      href={`tel:${phone.replace(/[^+\d]/gu, "")}`}
    >
      <Icon name="phone" />
      Call Transport
    </a>
  );
}

export function BackButton({ onPress }: { readonly onPress: () => void }) {
  return (
    <button
      className={`${FOCUS} text-pwa-accent -ml-2 flex min-h-12 items-center gap-1 rounded-lg pr-3 pl-1 font-semibold`}
      onClick={onPress}
      type="button"
    >
      <Icon name="back" />
      Today
    </button>
  );
}

/** A screen's title. It takes the focus when the screen replaces another. */
export function Title({
  children,
  ref,
  sub,
}: {
  readonly children: ReactNode;
  readonly ref?: Ref<HTMLHeadingElement>;
  readonly sub?: string;
}) {
  return (
    <div>
      <h1
        className="text-[1.75rem] leading-tight font-bold tracking-tight text-balance outline-none"
        ref={ref}
        tabIndex={-1}
      >
        {children}
      </h1>
      {sub ? <p className="text-pwa-muted">{sub}</p> : null}
    </div>
  );
}

/** The scrolling part of a screen. The part below it never moves. */
export function Body({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-3 pb-5 *:shrink-0">
      {children}
    </div>
  );
}

/** The controls under the thumb. `last` keeps them clear of the home indicator. */
export function Foot({
  children,
  last = false,
}: {
  readonly children: ReactNode;
  readonly last?: boolean;
}) {
  return (
    <div
      className={`border-pwa-rule bg-pwa-background flex shrink-0 flex-col gap-3 border-t-2 px-4 pt-3 ${
        last ? "pb-[max(1.25rem,env(safe-area-inset-bottom))]" : "pb-3"
      }`}
    >
      {children}
    </div>
  );
}

/** The middle of a screen that has one thing to say. */
export function Middle({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-3.5">
      {children}
    </div>
  );
}

export function BigTime({
  at,
  unsure = false,
}: {
  readonly at: Date;
  readonly unsure?: boolean;
}) {
  const { clock, half } = timeParts(at);
  return (
    <p className="text-[clamp(3.5rem,20.3vw,4.75rem)] leading-none font-bold tracking-tighter tabular-nums">
      {clock}
      <span className="ml-2 text-[2rem] tracking-tight">
        {half}
        {unsure ? "?" : ""}
      </span>
    </p>
  );
}

export function ErrorLine({ children }: { readonly children: ReactNode }) {
  return (
    <p
      className="text-pwa-bad flex items-start gap-1.5 font-semibold"
      role="alert"
    >
      <span className="mt-0.5">
        <Icon name="warn" small />
      </span>
      <span>{children}</span>
    </p>
  );
}

export function Panel({
  bad = false,
  children,
}: {
  readonly bad?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={`rounded-xl px-4 py-3.5 ${bad ? "border-pwa-bad border-2" : "bg-pwa-surface"}`}
    >
      {children}
    </div>
  );
}

const SOURCE = {
  plan: "border-pwa-muted border-2 border-dashed",
  seen: "border-pwa-accent bg-pwa-accent text-pwa-on-accent border-2",
  warn: "border-pwa-bad border-2",
} as const;

/**
 * How sure a time is. Dashed: a plan, nobody has seen the bus. Filled: a driver
 * marked it. Red outline: do not rely on it. The words say the same.
 */
export function Source({
  children,
  kind,
  title,
}: {
  readonly children?: ReactNode;
  readonly kind: keyof typeof SOURCE;
  readonly title: string;
}) {
  const icon = { plan: "clock", seen: "bus", warn: "warn" } as const;
  return (
    <div
      className={`flex items-start gap-3 rounded-[14px] px-4 py-3.5 ${SOURCE[kind]}`}
    >
      <span className={`mt-px ${kind === "warn" ? "text-pwa-bad" : ""}`}>
        <Icon name={icon[kind]} />
      </span>
      <div>
        <p
          className={`text-lg leading-snug font-semibold ${kind === "warn" ? "text-pwa-bad" : ""}`}
        >
          {title}
        </p>
        {children ? <p>{children}</p> : null}
      </div>
    </div>
  );
}

export function WaySwitch({
  onChange,
  way,
}: {
  readonly onChange: (way: Way) => void;
  readonly way: Way;
}) {
  return (
    <fieldset className="border-pwa-muted grid grid-cols-2 overflow-hidden rounded-xl border-2">
      <legend className="sr-only">Direction</legend>
      {(["work", "home"] as const).map((item) => (
        <button
          aria-pressed={way === item}
          className="aria-pressed:bg-pwa-text aria-pressed:text-pwa-background focus-visible:outline-pwa-accent min-h-12 text-lg font-semibold focus-visible:outline-3 focus-visible:-outline-offset-4"
          key={item}
          onClick={() => onChange(item)}
          type="button"
        >
          {item === "work" ? "To work" : "Home"}
        </button>
      ))}
    </fieldset>
  );
}

/** Says what was just recorded. `onUndo` is set while it can be taken back. */
export function Recorded({
  onUndo,
  text,
  undoLabel,
}: {
  readonly onUndo?: () => void;
  readonly text: string;
  /** What a screen reader hears; it starts with the word on the button. */
  readonly undoLabel?: string;
}) {
  return (
    <div className="bg-pwa-text text-pwa-background flex min-h-12 items-center justify-between gap-2 rounded-xl px-4 py-1 font-semibold">
      <span role="status">{text}</span>
      {onUndo ? (
        <button
          aria-label={undoLabel}
          className="min-h-12 shrink-0 rounded-lg px-3 font-bold underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-current"
          onClick={onUndo}
          type="button"
        >
          Undo
        </button>
      ) : null}
    </div>
  );
}
