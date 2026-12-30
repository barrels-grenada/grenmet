import { AdminShell } from "@barrelsgd/admin-kit/components/admin-shell";
import { barrelsContactHref } from "@barrelsgd/ui/lib/support";
import { Compass, LifeBuoy, Ticket } from "lucide-react";
import type { OrganiserOption } from "@/domain/types";
import { env } from "@/env";
import type { ShellEvent } from "@/lib/dash-navigation";
import { dashNavigation } from "@/lib/dash-navigation";
import { OrganiserSwitcher } from "./organiser-switcher";
import { RememberEvent } from "./remember-event";

/**
 * Organiser console frame: the shared admin shell from `@barrelsgd/admin-kit`
 * (ADR-0068; sidebar, search, phone tab bar, account menu), with the Events
 * navigation. The page supplies its own content, so it draws no `<main>`: the
 * shell owns that landmark. `event` is the event in the URL, or the one the
 * member last opened on the overview, events and team screens.
 */
export function DashShell({
  children,
  currentOrganiser,
  event = null,
  eventName,
  organisers = [],
  viewerAccount,
  viewerName,
}: {
  children: React.ReactNode;
  /** Slug of the organiser the console is acting for; none means no workspace yet. */
  currentOrganiser?: string;
  /** The selected event, or null when none is selected. */
  event?: ShellEvent | null;
  /** The organiser's name (or a plain title while there is no workspace). */
  eventName: string;
  /** Everything the member manages; a switcher shows when there are several. */
  organisers?: readonly OrganiserOption[];
  /** Whose page this is: sign-out from an old page then ends nobody else's sign-in. */
  viewerAccount: string | undefined;
  /** The signed-in viewer's display name, from the server. */
  viewerName: string;
}) {
  const name = viewerName.trim() || "Signed-in member";
  const switcher =
    currentOrganiser && organisers.length > 1 ? (
      <OrganiserSwitcher current={currentOrganiser} organisers={organisers} />
    ) : null;

  return (
    <>
      {event ? <RememberEvent listingId={event.id} /> : null}
      <AdminShell
        brand={{
          href: "/dash",
          logo: (
            <span
              aria-hidden="true"
              className="bg-sidebar-primary text-sidebar-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg"
            >
              <Ticket className="size-4" />
            </span>
          ),
          name: "Barrels Events",
        }}
        breadcrumb={
          <span className="text-muted-foreground block truncate text-sm">
            {event?.title ?? eventName}
          </span>
        }
        layoutControls={false}
        navigation={dashNavigation(event, currentOrganiser !== undefined)}
        themeSwitcher={false}
        user={{
          // The line under the name is the organiser the console acts for.
          user: { email: eventName, name },
          links: [
            { href: "/", label: "View public site", icon: <Compass /> },
            {
              href: barrelsContactHref(env.NEXT_PUBLIC_SITE_URL),
              label: "Support",
              icon: <LifeBuoy />,
            },
          ],
          signOut: {
            action: "/auth/logout",
            fields: viewerAccount ? { account: viewerAccount } : undefined,
          },
        }}
      >
        <div className="space-y-6">
          {switcher}
          {children}
        </div>
      </AdminShell>
    </>
  );
}
