import { SignInWatch } from "@barrelsgd/admin-kit/components/sign-in-watch";
import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { filterNavigation } from "@barrelsgd/admin-kit/lib/navigation";
import { signOutOf } from "@barrelsgd/admin-kit/lib/sign-out";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import {
  Building2,
  CalendarClock,
  CarFront,
  ClipboardCheck,
  ClipboardList,
  Gauge,
  HandCoins,
  IdCard,
  Inbox,
  KeyRound,
  Package,
  Shield,
  ShieldCheck,
  Siren,
  Wrench,
} from "lucide-react";
import { reportNavigation } from "@/components/report-navigation";
import type { ServiceId } from "@/components/services/navigation";
import { ServicesShell } from "@/components/services/services-shell";
import { KeptWordsFor } from "@/components/writer";
import type { FieldMenu } from "@/lib/field-menu";
import { fieldMenu, NO_FIELD_WORK } from "@/lib/field-menu";
import type { OpsMenu } from "@/lib/menu";

const NO_MENU: OpsMenu = { requests: false, safety: false };

/**
 * The Ops navigation (docs/design/ops.md). `requires` is the hint
 * `filterNavigation` reads: "org" items need an organisation in the address,
 * "home" items are the organisation list. FastAPI still decides access on every
 * call, so no item is hidden for a permission the page itself checks. Safety,
 * Requests and the field work are the exceptions: most people have no access to
 * them, so they show only when FastAPI let this person read them (`menuFor`,
 * `fieldMenu`).
 */
const NAVIGATION: AdminNavGroup[] = [
  {
    id: "home",
    items: [
      {
        id: "organisations",
        title: "Your organisations",
        url: "/",
        activeMatch: "exact",
        icon: <Building2 />,
        requires: "home",
        tab: true,
      },
    ],
  },
];

function orgNavigation(
  org: string,
  menu: OpsMenu,
  field: FieldMenu
): AdminNavGroup[] {
  const base = `/${encodeURIComponent(org)}`;
  return [
    {
      id: "picture",
      items: [
        {
          id: "now",
          title: "Now",
          url: base,
          activeMatch: "exact",
          icon: <Gauge />,
          requires: "org",
          tab: true,
        },
        {
          id: "incidents",
          title: "Incidents",
          url: `${base}/incidents`,
          icon: <Siren />,
          requires: "org",
          tab: true,
        },
        {
          id: "log",
          title: "Ops log",
          url: `${base}/log`,
          icon: <ClipboardList />,
          requires: "org",
          tab: true,
        },
        ...reportNavigation(base),
        ...(menu.requests
          ? [
              {
                id: "requests",
                title: "Requests",
                url: `${base}/requests`,
                icon: <Inbox />,
                requires: "org",
              },
            ]
          : []),
        ...(field.inspections
          ? [
              {
                id: "inspections",
                title: "Inspections",
                url: `${base}/inspections`,
                icon: <ClipboardCheck />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.vehicles
          ? [
              {
                id: "vehicles",
                title: "Vehicles",
                url: `${base}/vehicles`,
                icon: <CarFront />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.keys
          ? [
              {
                id: "keys",
                title: "Keys",
                url: `${base}/keys`,
                icon: <KeyRound />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.passes
          ? [
              {
                id: "passes",
                title: "Passes",
                url: `${base}/passes`,
                icon: <IdCard />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.security
          ? [
              {
                id: "security",
                title: "Security",
                url: `${base}/security`,
                icon: <Shield />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.tenancies
          ? [
              {
                id: "tenancies",
                title: "Tenants",
                url: `${base}/tenancies`,
                icon: <Building2 />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.budget
          ? [
              {
                id: "budget",
                title: "Budget",
                url: `${base}/budget`,
                icon: <HandCoins />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.purchases
          ? [
              {
                id: "purchase-orders",
                title: "Purchase orders",
                url: `${base}/purchase-orders`,
                icon: <HandCoins />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.work
          ? [
              {
                id: "work",
                title: "Work orders",
                url: `${base}/work`,
                icon: <Wrench />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
        ...(field.assets
          ? [
              {
                id: "assets",
                title: "Assets",
                url: `${base}/assets`,
                icon: <Package />,
                requires: "org",
              },
            ]
          : []),
        ...(field.schedules
          ? [
              {
                id: "schedules",
                title: "Maintenance schedules",
                url: `${base}/schedules`,
                icon: <CalendarClock />,
                requires: "org",
              },
            ]
          : []),
        ...(menu.safety
          ? [
              {
                id: "safety",
                title: "Safety",
                url: `${base}/safety`,
                icon: <ShieldCheck />,
                requires: "org",
                tab: true,
              },
            ]
          : []),
      ],
    },
  ];
}

/** The sidebar for the page: the organisation's views, or the home list. */
export function opsNavigation(
  org?: string,
  menu: OpsMenu = NO_MENU,
  field: FieldMenu = NO_FIELD_WORK
): AdminNavGroup[] {
  const groups = [
    ...NAVIGATION,
    ...(org ? orgNavigation(org, menu, field) : []),
  ];
  const has = org ? "org" : "home";
  return filterNavigation(groups, (item) => item.requires === has);
}

/**
 * Every organisation in Ops sees the same mark, because none can hold a logo of
 * its own yet. Decorative: the name beside it says "Ops".
 */
function OpsMark() {
  return (
    <span
      aria-hidden="true"
      className="bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg text-base font-bold"
    >
      O
    </span>
  );
}

/**
 * The Ops frame: the shared admin shell (`@barrelsgd/admin-kit`, ADR-0068) with
 * the GMS palette from `globals.css`. The wall screen (#3785, `?wall=1`) is the
 * one route without chrome: it is read at 3 m on an unattended screen.
 */
export async function Shell({
  account,
  children,
  email,
  name,
  org,
  menu,
  service,
  title,
  wall = false,
}: Readonly<{
  /** The signed-in account's id. */
  account: string;
  children: React.ReactNode;
  email: string;
  name?: string;
  org?: string;
  /** What this person may open besides the plain views (`menuFor`). */
  menu?: OpsMenu;
  /** The airport service whose page this is (`ServiceFrame`). */
  service?: ServiceId;
  title: string;
  wall?: boolean;
}>) {
  if (wall) {
    // Wall screen (#3785): no chrome, no pointer targets; the whole width is the picture.
    // The watch covers it at its time also without a connection, so no old picture stays.
    return (
      <>
        <SignInWatch
          account={account}
          coverOthers
          name={name ?? email}
          signOut={signOutOf(account, { action: "/auth/logout" })}
        />
        <div className="flex min-h-screen cursor-none flex-col px-8 py-6">
          <SkipLink />
          <p className="mb-4 text-4xl font-bold">{title}</p>
          <main
            className="w-full flex-1 outline-none"
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
          >
            {children}
          </main>
        </div>
      </>
    );
  }
  const field = org ? await fieldMenu(org) : NO_FIELD_WORK;
  return (
    <ServicesShell
      brand={{
        href: "/",
        logo: <OpsMark />,
        name: "Ops",
      }}
      breadcrumb={
        <span className="text-muted-foreground text-sm">{title}</span>
      }
      layoutControls={false}
      navigation={opsNavigation(org, menu, field)}
      service={service}
      staffSignIn={{
        account,
        coverOthers: true,
        signOut: { action: "/auth/logout" },
      }}
      themeSwitcher={false}
      user={{
        user: { email, name: name ?? email },
        signOut: { action: "/auth/logout" },
      }}
    >
      <KeptWordsFor account={account} />
      <div className="space-y-6">{children}</div>
    </ServicesShell>
  );
}
