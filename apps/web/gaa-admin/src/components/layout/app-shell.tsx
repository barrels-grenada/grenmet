import {
  SIDEBAR_COLLAPSIBLE_VALUES,
  SIDEBAR_VARIANT_VALUES,
} from "@barrelsgd/theme/lib/layout";
import { getPreference } from "@barrelsgd/theme/lib/server-actions";
import { Separator } from "@barrelsgd/ui/components/ui/separator";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@barrelsgd/ui/components/ui/sidebar";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import { cn } from "@barrelsgd/ui/lib/utils";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { getCapDeskUrl } from "@/lib/env";
import { CapDeskNavigation } from "@/navigation/cap-desk-navigation";
import { AppSidebar } from "./app-sidebar";
import { LayoutControls } from "./layout-controls";
import type { NavUserData } from "./nav-user";
import { PageTransition } from "./page-transition";
import { SearchDialog } from "./search-dialog";
import { ThemeSwitcher } from "./theme-switcher";

export async function AppShell({
  children,
  user,
}: {
  readonly children: ReactNode;
  readonly user: NavUserData;
}) {
  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";
  const [variant, collapsible] = await Promise.all([
    getPreference("sidebar_variant", SIDEBAR_VARIANT_VALUES, "inset"),
    getPreference("sidebar_collapsible", SIDEBAR_COLLAPSIBLE_VALUES, "icon"),
  ]);

  return (
    <CapDeskNavigation deskUrl={getCapDeskUrl()}>
      <SkipLink />
      <SidebarProvider
        defaultOpen={defaultOpen}
        style={
          {
            "--sidebar-width": "calc(var(--spacing) * 68)",
          } as React.CSSProperties
        }
      >
        <AppSidebar collapsible={collapsible} user={user} variant={variant} />
        <SidebarInset
          className={cn(
            "[html[data-content-layout=centered]_&>*]:mx-auto",
            "[html[data-content-layout=centered]_&>*]:w-full",
            "[html[data-content-layout=centered]_&>*]:max-w-screen-2xl",
            // Data pages (WideContent) always use the full width.
            "[html[data-content-layout=centered]_&>*:has([data-content-width=wide])]:max-w-none",
            "peer-data-[variant=inset]:border",
            "[--dashboard-header-height:--spacing(12)]",
            "min-w-0 overflow-x-hidden"
          )}
        >
          <header
            className={cn(
              "flex h-12 shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12",
              "[html[data-navbar-style=sticky]_&]:bg-background/50 [html[data-navbar-style=sticky]_&]:sticky [html[data-navbar-style=sticky]_&]:top-0 [html[data-navbar-style=sticky]_&]:z-50 [html[data-navbar-style=sticky]_&]:overflow-hidden [html[data-navbar-style=sticky]_&]:rounded-t-[inherit] [html[data-navbar-style=sticky]_&]:backdrop-blur-md"
            )}
          >
            <div className="flex w-full items-center justify-between px-4 lg:px-6">
              <div className="flex items-center gap-1 lg:gap-2">
                <SidebarTrigger className="-ml-1" />
                <Separator
                  className="mx-2 data-[orientation=vertical]:h-4 data-[orientation=vertical]:self-center"
                  orientation="vertical"
                />
                <SearchDialog />
              </div>
              <div className="flex items-center gap-2">
                <NotificationBell />
                <LayoutControls />
                <ThemeSwitcher />
              </div>
            </div>
          </header>
          <div
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden p-4 outline-none has-data-[content-padding=false]:p-0 md:p-6 md:has-data-[content-padding=false]:p-0"
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
          >
            <PageTransition>{children}</PageTransition>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </CapDeskNavigation>
  );
}
