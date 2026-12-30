import { BarrelsLockup } from "@barrelsgd/ui/components/barrels-lockup";
import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import {
  BARRELS_SUPPORT_EMAIL,
  BARRELS_SUPPORT_HREF,
} from "@barrelsgd/ui/lib/support";
import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import type { ReactNode } from "react";
import { inlineLinkClass } from "@/components/form-styles";
import { ThemeToggle } from "@/components/theme-toggle";

export { AuthHeading } from "@/components/auth-columns";

interface AuthShellProps {
  readonly children: ReactNode;
  /** The page is made of `AuthColumns`: two columns on a wide screen. */
  readonly columns?: boolean;
  /**
   * Signed-in account pages pass their app list here. Signed-out pages pass
   * nothing: a visitor never sees the apps other organisations run.
   */
  readonly sidebar?: ReactNode;
  /** Account pages need a wider content column than a single form. */
  readonly wide?: boolean;
}

/**
 * The Barrels frame for every page in this app. A phone gets the plain page, edge
 * to edge; from 768px the page is a card on a quiet ground.
 */
export function AuthShell({
  children,
  columns = false,
  sidebar,
  wide = false,
}: AuthShellProps) {
  return (
    <div className="bg-background text-foreground md:bg-muted dark:md:bg-background flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 pt-3 md:px-8 md:pt-5">
        <Link className="inline-flex min-h-11 items-center" href="/">
          <BarrelsLockup />
        </Link>
        <ThemeToggle />
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 gap-12 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] md:px-8">
        {sidebar ? (
          <aside
            className="hidden w-60 shrink-0 pt-8 lg:block"
            data-testid="app-panel"
          >
            {sidebar}
          </aside>
        ) : null}

        <main
          className="flex min-w-0 flex-1 flex-col pt-6 focus:outline-none md:pt-12"
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          <div
            className={cn(
              "mx-auto w-full",
              wide ? "max-w-2xl" : "max-w-md md:max-w-lg",
              columns && "lg:max-w-none"
            )}
          >
            <div
              className={cn(
                "md:border-border md:bg-background space-y-6 md:rounded-3xl md:border md:p-10",
                columns && "lg:p-14"
              )}
            >
              {children}
            </div>
            <div className="text-muted-foreground text-body mt-8 flex flex-col items-center gap-x-6 text-center md:mt-5 lg:flex-row lg:justify-between lg:px-2 lg:text-left">
              <p className="text-pretty">
                Need help with your Barrels account? Email Barrels Grenada
                support at{" "}
                <a className={inlineLinkClass} href={BARRELS_SUPPORT_HREF}>
                  {BARRELS_SUPPORT_EMAIL}
                </a>
                .
              </p>
              <PrivacyChoicesButton className="min-h-11 shrink-0 cursor-pointer underline underline-offset-4" />
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
