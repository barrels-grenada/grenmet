/*
 * The line icons of the shared bars (Lucide, ISC licence). Decoration only: the
 * words beside an icon, or the button's label, say what it does.
 */

const PATHS = {
  account: [
    "M18 20a6 6 0 0 0-12 0",
    "M12 14a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
    "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z",
  ],
  basket: [
    "m15 11-1 9",
    "m19 11-4-7",
    "M2 11h20",
    "m3.5 11 1.6 7.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6l1.7-7.4",
    "M4.5 15.5h15",
    "m5 11 4-7",
    "m9 11 1 9",
  ],
  check: ["M20 6 9 17l-5-5"],
  close: ["M18 6 6 18", "m6 6 12 12"],
  down: ["m6 9 6 6 6-6"],
  edit: [
    "M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8L2 21.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5z",
    "m15 5 4 4",
  ],
  left: ["m15 18-6-6 6-6"],
  minus: ["M5 12h14"],
  plus: ["M5 12h14", "M12 5v14"],
  receipt: [
    "M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z",
    "M14 8H8",
    "M16 12H8",
    "M13 16H8",
  ],
  right: ["m9 18 6-6-6-6"],
  route: [
    "M6 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
    "M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15",
    "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  ],
  search: ["m21 21-4.3-4.3", "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z"],
  skipped: ["M17 5v14", "m6 6 7 6-7 6"],
  store: [
    "m2 7 4.4-4.4A2 2 0 0 1 7.8 2h8.3a2 2 0 0 1 1.4.6L22 7",
    "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8",
    "M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4",
    "M2 7h20",
    "M22 7v3a2 2 0 0 1-2 2 2.7 2.7 0 0 1-1.6-.6.7.7 0 0 0-.8 0A2.7 2.7 0 0 1 16 12a2.7 2.7 0 0 1-1.6-.6.7.7 0 0 0-.8 0A2.7 2.7 0 0 1 12 12a2.7 2.7 0 0 1-1.6-.6.7.7 0 0 0-.8 0A2.7 2.7 0 0 1 8 12a2.7 2.7 0 0 1-1.6-.6.7.7 0 0 0-.8 0A2.7 2.7 0 0 1 4 12a2 2 0 0 1-2-2V7",
  ],
  van: [
    "M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2",
    "M15 18H9",
    "M19 18h2a1 1 0 0 0 1-1v-3.7a1 1 0 0 0-.2-.6l-3.5-4.3a1 1 0 0 0-.8-.4H14",
    "M17 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
    "M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
  ],
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  className = "size-6",
  name,
}: {
  readonly className?: string;
  readonly name: IconName;
}) {
  return (
    <svg
      aria-hidden="true"
      className={`shrink-0 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="2"
      viewBox="0 0 24 24"
    >
      {PATHS[name].map((path) => (
        <path d={path} key={path} />
      ))}
    </svg>
  );
}
