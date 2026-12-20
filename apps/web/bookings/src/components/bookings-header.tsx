import { AppLauncher } from "@barrelsgd/ui/components/app-launcher";
import { SharedHeader } from "@barrelsgd/ui/components/shared-header";
import { fallbackLauncherGroups } from "@barrelsgd/ui/lib/app-launcher";
import Link from "next/link";
import { AccountControl } from "@/components/account-control";
import { env } from "@/env";

/**
 * The shared Barrels header (ADR-0087) on the public Bookings pages: the
 * "Bookings, from Barrels" mark, the app grid and the account control ("Sign
 * in" for a guest, the account menu once signed in). The pages stay light:
 * the header is drawn from tokens and adds no theme switch. This app does not
 * read the person's app list, so the grid is the public list; it names only
 * the apps whose address this host knows.
 */
export function BookingsHeader({
  className,
  returnTo = "/",
}: Readonly<{ className?: string; returnTo?: string }>) {
  return (
    <SharedHeader
      account={<AccountControl returnTo={returnTo} />}
      apps={
        <AppLauncher
          groups={fallbackLauncherGroups({
            account: env.ACCOUNT_APP_URL,
            bookings: "/",
          })}
        />
      }
      brand={{ appName: "Bookings", kind: "app" }}
      className={className}
      renderLink={({ children, className: linkClass, label }) => (
        <Link aria-label={label} className={linkClass} href="/">
          {children}
        </Link>
      )}
    />
  );
}
