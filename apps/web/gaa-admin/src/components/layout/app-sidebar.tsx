"use client";

import { Logo } from "@barrelsgd/gms/components/logo";
import { usePreferencesStore } from "@barrelsgd/theme/components/preferences-provider";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@barrelsgd/ui/components/ui/sidebar";
import Link from "next/link";
import { useShallow } from "zustand/react/shallow";
import { useCapDeskUrl } from "@/navigation/cap-desk-navigation";
import { sidebarItemsForCapDesk } from "@/navigation/sidebar-items";
import { NavMain } from "./nav-main";
import { NavUser, type NavUserData } from "./nav-user";

interface AppSidebarProps extends React.ComponentProps<typeof Sidebar> {
  readonly user: NavUserData;
}

export function AppSidebar({ user, ...props }: AppSidebarProps) {
  const { sidebarVariant, sidebarCollapsible, isSynced } = usePreferencesStore(
    useShallow((s) => ({
      sidebarVariant: s.sidebarVariant,
      sidebarCollapsible: s.sidebarCollapsible,
      isSynced: s.isSynced,
    }))
  );

  const deskUrl = useCapDeskUrl();
  const variant = isSynced ? sidebarVariant : props.variant;
  const collapsible = isSynced ? sidebarCollapsible : props.collapsible;

  return (
    <Sidebar {...props} collapsible={collapsible} variant={variant}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              aria-label="GMS Admin home"
              render={<Link href="/" />}
              size="lg"
            >
              <span className="hidden items-center group-data-[collapsible=icon]:flex">
                <Logo className="size-7 shrink-0" variant="icon" />
              </span>
              <span className="flex items-center group-data-[collapsible=icon]:hidden">
                <Logo className="h-7 w-auto" priority variant="primary" />
              </span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      {/* A thin, quiet scrollbar that stays visible (touch and keyboard users
          still see there is more menu); the shared `no-scrollbar` class is
          not defined, so Windows drew a full-width bar. */}
      <SidebarContent className="[scrollbar-width:thin] [scrollbar-color:var(--border)_transparent]">
        <NavMain items={sidebarItemsForCapDesk(deskUrl)} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  );
}
