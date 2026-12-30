import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { SignInWatch } from "@barrelsgd/admin-kit/components/sign-in-watch";
import type { AdminNavGroup } from "@barrelsgd/admin-kit/lib/navigation";
import { filterNavigation } from "@barrelsgd/admin-kit/lib/navigation";
import { signOutOf } from "@barrelsgd/admin-kit/lib/sign-out";
import { Logo } from "@barrelsgd/gms/components/logo";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import {
  Building2,
  ClipboardList,
  Gauge,
  Inbox,
  ShieldCheck,
  Siren,
} from "lucide-react";
import { reportNavigation } from "@/components/report-navigation";
import type { OpsMenu } from "@/lib/menu";

const NO_MENU: OpsMenu = { requests: false, safety: false };

/**
 * The Ops navigation (docs/design/ops.md). `requires` is the hint
 * `filterNavigation` reads: "org" items need an organisation in the address,
 * "home" items are the organisation list. FastAPI still decides access on every
 * call, so no item is hidden for a permission the page itself checks. Safety and
 * Requests are the exception: most people have no access to them, so each shows
 * only when FastAPI let this person read it (`menuFor`).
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

function orgNavigation(org: string, menu: OpsMenu): AdminNavGroup[] {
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
  menu: OpsMenu = NO_MENU
): AdminNavGroup[] {
  const groups = [...NAVIGATION, ...(org ? orgNavigation(org, menu) : [])];
  const has = org ? "org" : "home";
  return filterNavigation(groups, (item) => item.requires === has);
}

/**
 * The Ops frame: the shared admin shell (`@barrelsgd/admin-kit`, ADR-0068) with
 * the GMS palette from `globals.css`. The wall screen (#3785, `?wall=1`) is the
 * one route without chrome: it is read at 3 m on an unattended screen.
 */
export function Shell({
  account,
  children,
  email,
  name,
  org,
  menu,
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
  return (
    <AdminShell
      brand={{
        href: "/",
        logo: <Logo alt="" className="h-8 w-auto" variant="monogram" />,
        name: "Ops",
      }}
      breadcrumb={
        <span className="text-muted-foreground text-sm">{title}</span>
      }
      layoutControls={false}
      navigation={opsNavigation(org, menu)}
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
      <div className="space-y-6">{children}</div>
    </AdminShell>
  );
}
