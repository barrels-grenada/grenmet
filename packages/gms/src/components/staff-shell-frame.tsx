import { Separator } from "@barrelsgd/ui/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@barrelsgd/ui/components/ui/sidebar";
import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import Link from "next/link";
import type { ReactNode } from "react";
import type { StaffNavGroup } from "../staff-nav";
import { Logo } from "./logo";
import { StaffNav } from "./staff-nav";

export interface StaffShellProps {
  readonly children: ReactNode;
  /** Width and spacing classes for the content column. */
  readonly contentClassName?: string;
  /** Signed-in person shown above Sign out. */
  readonly email: string;
  /** Small print under the page; defaults to none. */
  readonly footer?: ReactNode;
  /** Text in the top bar next to the sidebar toggle. */
  readonly headerText: string;
  /** Sidebar title link target. */
  readonly homeHref: string;
  /** Replaces the default `/auth/logout` POST form action. */
  readonly logoutAction?: string;
  /** Navigation, already filtered by what the person may see. */
  readonly navGroups: readonly StaffNavGroup[];
  readonly navLabel: string;
  readonly subtitle?: string;
  readonly title: string;
}

/** The staff shell markup; `StaffShell` supplies the saved sidebar state. */
export function StaffShellFrame({
  defaultOpen,
  children,
  contentClassName = "max-w-5xl space-y-6",
  email,
  footer,
  headerText,
  homeHref,
  logoutAction = "/auth/logout",
  navGroups,
  navLabel,
  subtitle = "Grenada Meteorological Service",
  title,
}: StaffShellProps & { readonly defaultOpen: boolean }) {
  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <Sidebar variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                aria-label={`${title} home`}
                render={<Link href={homeHref as never} />}
                size="lg"
              >
                <Logo
                  alt="Grenada Meteorological Service"
                  className="h-7 w-auto"
                  variant="monogram"
                />
                <span className="leading-tight">
                  <span className="block font-semibold">{title}</span>
                  <span className="text-muted-foreground block text-xs">
                    {subtitle}
                  </span>
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <StaffNav groups={navGroups} label={navLabel} />
        </SidebarContent>
        <SidebarFooter>
          <p className="text-muted-foreground truncate px-2 text-xs">{email}</p>
          <form action={logoutAction} method="post">
            <button
              className="hover:bg-muted min-h-11 w-full rounded-md border px-2.5 py-1 text-sm"
              type="submit"
            >
              Sign out
            </button>
          </form>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="min-w-0 overflow-x-hidden">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator
            className="mx-2 data-[orientation=vertical]:h-4 data-[orientation=vertical]:self-center"
            orientation="vertical"
          />
          <p className="text-muted-foreground text-sm">{headerText}</p>
        </header>
        <div
          className={`mx-auto w-full ${contentClassName} min-w-0 flex-1 p-4 outline-none md:p-6`}
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          {children}
        </div>
        {footer ? (
          <footer className="text-muted-foreground border-t px-4 py-4 text-center text-xs">
            {footer}
          </footer>
        ) : null}
      </SidebarInset>
    </SidebarProvider>
  );
}
