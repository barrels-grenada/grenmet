"use client";

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@barrelsgd/ui/components/ui/sidebar";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { StaffNavGroup } from "../staff-nav";
import { isStaffNavItemActive } from "../staff-nav";

export function StaffNav({
  groups,
  label,
}: {
  readonly groups: readonly StaffNavGroup[];
  readonly label: string;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label={label}>
      {groups.map((group) => (
        <SidebarGroup key={group.id}>
          <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => {
                const active = isStaffNavItemActive(item, pathname);
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={active}
                      render={
                        <Link
                          aria-current={active ? "page" : undefined}
                          href={item.href as Route}
                        />
                      }
                    >
                      <span>{item.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </nav>
  );
}
