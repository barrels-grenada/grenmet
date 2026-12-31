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
import type { CSSProperties, ReactNode } from "react";
import type { AdminNavGroup } from "../lib/navigation";
import { getTabItems } from "../lib/navigation";
import { signOutOf, toList } from "../lib/sign-out";
import type { AdminSearchProps } from "./admin-search";
import { AdminSearch } from "./admin-search";
import type { AdminBrand, AdminUserSlot } from "./admin-sidebar";
import { AdminSidebar } from "./admin-sidebar";
import { AdminTabBar } from "./admin-tab-bar";
import type { LayoutControlsProps } from "./layout-controls";
import { LayoutControls } from "./layout-controls";
import type { NavUserSignOut } from "./nav-user";
import { SignInWatch } from "./sign-in-watch";
import { ThemeSwitcher } from "./theme-switcher";
import { WhoIsSignedIn } from "./who-is-signed-in";

// The shell grows with its content, so the document owns vertical scrolling.
const TAB_BAR_CLEARANCE_CLASS =
  "max-md:pb-(--admin-tab-bar-clearance) max-md:[html:has(&)]:scroll-pb-(--admin-tab-bar-clearance) max-md:[html:has(&)]:[--admin-tab-bar-clearance:calc(5rem+env(safe-area-inset-bottom))]";

export interface AdminShellSlots {
  readonly brand: AdminBrand;
  /** The page context after the sidebar toggle, for example a breadcrumb. */
  readonly breadcrumb?: ReactNode;
  readonly children: ReactNode;
  /** Props for the layout controls popover; `false` hides it. Default: shown. */
  readonly layoutControls?: LayoutControlsProps | boolean;
  readonly navigation: readonly AdminNavGroup[];
  /** A notification bell or similar, placed before the display controls. */
  readonly notifications?: ReactNode;
  /** Search palette on (default) or off, or its extra options. */
  readonly search?:
    | Pick<AdminSearchProps, "extraEntries" | "fallbackGroup" | "placeholder">
    | boolean;
  /**
   * Staff apps: show the person's name with "Not you?" in the top bar, and lock the
   * page when nothing is done for a while (`SignInWatch`). `account` is whom the page
   * is for, `signOut` ends the sign-in on this computer. Default: neither.
   */
  readonly staffSignIn?: {
    readonly account: string;
    /** For an app without `PerAccount`: cover the page of another account. */
    readonly coverOthers?: boolean;
    readonly signOut: NavUserSignOut;
  };
  /** Phone bottom tab bar: shown (default) when any item is flagged `tab`. */
  readonly tabBar?: boolean;
  /** Light/dark/system button on (default) or off. */
  readonly themeSwitcher?: boolean;
  readonly user: AdminUserSlot;
}

export interface AdminShellFrameProps extends AdminShellSlots {
  readonly collapsible: "icon" | "offcanvas";
  readonly defaultOpen: boolean;
  readonly variant: "sidebar" | "inset" | "floating";
}

function searchOptions(search: AdminShellSlots["search"]) {
  if (search === false) {
    return null;
  }
  return search === true || search === undefined ? {} : search;
}

function controlOptions(controls: AdminShellSlots["layoutControls"]) {
  if (controls === false) {
    return null;
  }
  return controls === true || controls === undefined ? {} : controls;
}

/**
 * LOW-LEVEL entry. Apps use `AdminShell`, which reads the saved sidebar state
 * from cookies and renders this. Render the frame directly only when every
 * value is already known (tests, previews, Storybook-style pages).
 */
export function AdminShellFrame({
  breadcrumb,
  brand,
  children,
  collapsible,
  defaultOpen,
  layoutControls,
  navigation,
  notifications,
  search,
  tabBar = true,
  themeSwitcher = true,
  staffSignIn,
  user,
  variant,
}: AdminShellFrameProps) {
  const searchProps = searchOptions(search);
  const controlProps = controlOptions(layoutControls);
  const signOut =
    staffSignIn && signOutOf(staffSignIn.account, staffSignIn.signOut);
  const sidebarUser = staffSignIn
    ? {
        ...user,
        signOut: toList(user.signOut).map((option) =>
          signOutOf(staffSignIn.account, option)
        ),
      }
    : user;
  const hasTabBar = tabBar && getTabItems(navigation).length > 0;

  return (
    <>
      <SkipLink />
      <SidebarProvider
        defaultOpen={defaultOpen}
        style={
          {
            "--sidebar-width": "calc(var(--spacing) * 68)",
          } as CSSProperties
        }
      >
        <AdminSidebar
          brand={brand}
          collapsible={collapsible}
          navigation={navigation}
          user={sidebarUser}
          variant={variant}
        />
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
              // The safe-area insets are 0 unless the app sets viewport-fit=cover
              // (the Studio does), so other admin apps keep the 3 rem bar.
              "flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-2 border-b pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-[calc(3rem+env(safe-area-inset-top))] motion-reduce:transition-none",
              "[html[data-navbar-style=sticky]_&]:bg-background/50 [html[data-navbar-style=sticky]_&]:sticky [html[data-navbar-style=sticky]_&]:top-0 [html[data-navbar-style=sticky]_&]:z-50 [html[data-navbar-style=sticky]_&]:overflow-hidden [html[data-navbar-style=sticky]_&]:rounded-t-[inherit] [html[data-navbar-style=sticky]_&]:backdrop-blur-md"
            )}
          >
            <div className="flex w-full items-center justify-between gap-2 px-4 lg:px-6">
              <div className="flex min-w-0 items-center gap-1 lg:gap-2">
                <SidebarTrigger className="-ml-1 pointer-coarse:size-11" />
                <Separator
                  className="mx-2 data-[orientation=vertical]:h-4 data-[orientation=vertical]:self-center"
                  orientation="vertical"
                />
                {breadcrumb ? (
                  <div className="min-w-0 truncate">{breadcrumb}</div>
                ) : null}
                {searchProps ? (
                  <AdminSearch navigation={navigation} {...searchProps} />
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {staffSignIn && signOut ? (
                  <div className="max-sm:hidden">
                    <WhoIsSignedIn name={user.user.name} signOut={signOut} />
                  </div>
                ) : null}
                {notifications}
                {controlProps ? <LayoutControls {...controlProps} /> : null}
                {themeSwitcher ? <ThemeSwitcher /> : null}
              </div>
            </div>
          </header>
          {staffSignIn && signOut ? (
            // On a phone the bar has no room for a name: it gets its own line.
            <div className="flex justify-end border-b px-2 sm:hidden">
              <WhoIsSignedIn name={user.user.name} signOut={signOut} />
            </div>
          ) : null}
          {staffSignIn && signOut ? (
            <SignInWatch
              account={staffSignIn.account}
              coverOthers={staffSignIn.coverOthers}
              name={user.user.name}
              signOut={signOut}
            />
          ) : null}
          <div
            className={cn(
              "min-h-0 min-w-0 flex-1 overflow-x-hidden p-4 outline-none has-data-[content-padding=false]:px-0 has-data-[content-padding=false]:pt-0 md:p-6 md:has-data-[content-padding=false]:pb-0",
              // Keep the last line of the page clear of the phone tab bar.
              hasTabBar
                ? TAB_BAR_CLEARANCE_CLASS
                : "has-data-[content-padding=false]:pb-0"
            )}
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
          >
            {children}
          </div>
        </SidebarInset>
        {hasTabBar ? <AdminTabBar navigation={navigation} /> : null}
      </SidebarProvider>
    </>
  );
}
