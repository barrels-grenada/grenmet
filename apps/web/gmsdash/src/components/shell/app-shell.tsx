import { Logo } from "@barrelsgd/gms/components/logo";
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
import { cookies } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppNav } from "./app-nav";

/**
 * The signed-in shell: the same sidebar + header the other admin apps use
 * (`@barrelsgd/ui` sidebar primitives). Signed-out visitors never reach it.
 */
export async function AppShell({
  children,
  email,
}: {
  readonly children: ReactNode;
  readonly email: string;
}) {
  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <Sidebar variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                aria-label="GMS Dashboard home"
                render={<Link href="/" />}
                size="lg"
              >
                <Logo
                  alt="Grenada Meteorological Service"
                  className="h-7 w-auto"
                  variant="monogram"
                />
                <span className="leading-tight">
                  <span className="block font-semibold">GMS Dashboard</span>
                  <span className="text-muted-foreground block text-xs">
                    Grenada Meteorological Service
                  </span>
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <AppNav />
        </SidebarContent>
        <SidebarFooter>
          <p className="text-muted-foreground truncate px-2 text-xs">{email}</p>
          <form action="/auth/logout" method="post">
            <button
              className="hover:bg-muted w-full rounded-md border px-2.5 py-1 text-sm"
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
          <p className="text-muted-foreground text-sm">
            Official GMS products and model guidance, kept apart
          </p>
        </header>
        <main
          className="mx-auto w-full max-w-5xl min-w-0 flex-1 space-y-6 p-4 outline-none md:p-6"
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          {children}
        </main>
        <footer className="text-muted-foreground border-t px-4 py-4 text-center text-xs">
          A Grenada Meteorological Service client service, built by Barrels
          Grenada. Model guidance is not an official forecast.
        </footer>
      </SidebarInset>
    </SidebarProvider>
  );
}
