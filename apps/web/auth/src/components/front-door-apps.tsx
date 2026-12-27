import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import {
  Bus,
  CalendarCheck,
  ScanLine,
  Sparkles,
  Store,
  Ticket,
  Truck,
} from "lucide-react";

/**
 * The Barrels apps the sign-in page can show an icon for (ADR-0086, #3754), keyed
 * by registry key (`AppDefinition.key` in the API). Barrels products only: a
 * signed-out visitor never sees the apps other organisations run, so GAA and
 * GMS tools have no entry here and show no icon. Colours are existing theme
 * tokens, so both themes work.
 */
interface FrontDoorApp {
  /** Tailwind classes for the tile: a semantic background and its foreground. */
  readonly colour: string;
  /**
   * Signed in already? Ask "Continue as <name>" before handing a code to a
   * phone app (#3755). Everyday phone apps only: the scanner and staff tools
   * are not listed here, so their rules are unchanged.
   */
  readonly continueAs: boolean;
  readonly icon: LucideIcon;
  readonly label: string;
  /**
   * In the "more Barrels apps" row. The scanner is a work tool and Bus is not on
   * barrels.gd yet, so neither is advertised.
   */
  readonly listed: boolean;
}

export const FRONT_DOOR_APPS = {
  bookings: {
    colour: "bg-info text-info-foreground",
    continueAs: false,
    icon: CalendarCheck,
    label: "Bookings",
    listed: true,
  },
  events: {
    colour: "bg-warning text-warning-foreground",
    continueAs: false,
    icon: Ticket,
    label: "Events",
    listed: true,
  },
  shopkeeper: {
    colour: "bg-success text-success-foreground",
    continueAs: true,
    icon: Store,
    label: "Shop Keeper",
    listed: true,
  },
  salesbus: {
    colour: "bg-primary text-primary-foreground",
    continueAs: true,
    icon: Truck,
    label: "Salesbus",
    listed: true,
  },
  janitor: {
    colour: "bg-accent text-accent-foreground",
    continueAs: true,
    icon: Sparkles,
    label: "Janitor",
    listed: true,
  },
  bus: {
    colour: "bg-info text-info-foreground",
    continueAs: true,
    icon: Bus,
    label: "Bus",
    listed: false,
  },
  carpark: {
    colour: "bg-info text-info-foreground",
    continueAs: true,
    icon: Sparkles,
    label: "Barrels Parking",
    listed: false,
  },
  ticketing: {
    colour: "bg-success text-success-foreground",
    continueAs: false,
    icon: ScanLine,
    label: "Events Scanner",
    listed: false,
  },
} as const satisfies Record<string, FrontDoorApp>;

export type FrontDoorKey = keyof typeof FRONT_DOOR_APPS;

/** Names an app may still send: the scanner's retired registry key. */
const RETIRED_KEYS: Record<string, FrontDoorKey> = { printix: "ticketing" };

/** The entry for an `?app=` value, or null for an app this page has no icon for. */
export function frontDoorKey(requested: string | null): FrontDoorKey | null {
  const needle = requested?.trim().toLowerCase();
  if (!needle) return null;
  const key = RETIRED_KEYS[needle] ?? needle;
  return Object.hasOwn(FRONT_DOOR_APPS, key) ? (key as FrontDoorKey) : null;
}

/**
 * An everyday phone app asks "Continue as <name>" before it opens, so a shared
 * phone never opens it as the last account by accident (#3755).
 */
export function asksContinueAs(request: {
  app: string;
  codeChallenge?: string;
}): boolean {
  const key = frontDoorKey(request.app);
  return Boolean(
    key && FRONT_DOOR_APPS[key].continueAs && request.codeChallenge
  );
}

function Tile({
  className,
  entry,
}: {
  readonly className: string;
  readonly entry: FrontDoorApp;
}) {
  const Icon = entry.icon;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center",
        entry.colour,
        className
      )}
    >
      <Icon className="size-1/2" />
    </span>
  );
}

/** The app being signed in to: its icon tile and one plain sentence. */
export function AppIdentity({ appKey }: { readonly appKey: FrontDoorKey }) {
  const entry = FRONT_DOOR_APPS[appKey];
  return (
    <div className="flex items-center gap-3" data-testid="app-identity">
      <Tile className="size-14 rounded-2xl" entry={entry} />
      <p className="text-muted-foreground text-sm">
        You are signing in to{" "}
        <span className="text-foreground font-medium">{entry.label}</span> with
        your Barrels account.
      </p>
    </div>
  );
}

/** A row of the other Barrels apps, so the page reads as one Barrels sign-in. */
export function BarrelsAppsRow({
  current,
}: {
  readonly current: FrontDoorKey;
}) {
  const others = (Object.keys(FRONT_DOOR_APPS) as FrontDoorKey[]).filter(
    (key) => key !== current && FRONT_DOOR_APPS[key].listed
  );
  return (
    <section aria-label="Barrels apps" className="space-y-3">
      <p className="text-muted-foreground text-label font-mono tracking-widest uppercase">
        One Barrels account for
      </p>
      <ul className="flex flex-wrap gap-4">
        {others.map((key) => (
          <li
            className="flex w-16 flex-col items-center gap-1 text-center"
            key={key}
          >
            <Tile className="size-10 rounded-xl" entry={FRONT_DOOR_APPS[key]} />
            <span className="text-body-sm text-muted-foreground">
              {FRONT_DOOR_APPS[key].label}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
