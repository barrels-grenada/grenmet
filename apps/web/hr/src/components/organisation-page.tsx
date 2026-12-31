import { WideContent } from "@barrelsgd/admin-kit/components/wide-content";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageAccountProvider } from "@/components/account-form";

const PAGE_CLASS = "mx-auto flex w-full max-w-3xl flex-col gap-8";

interface PageProps {
  /** The person this page was read for, from its own session; null for a loading screen. */
  account: string | null;
  children: ReactNode;
}

/**
 * The page body every organisation page shares. The `main` landmark (and its
 * padding and skip-link target) belongs to the frame in `[orgSlug]/layout.tsx`:
 * the admin shell, or the plain frame.
 */
export function OrganisationPage({ account, children }: PageProps) {
  return (
    <PageAccountProvider account={account}>
      <div className={PAGE_CLASS}>{children}</div>
    </PageAccountProvider>
  );
}

/** The same body for a page that holds a wide table. */
export function WideOrganisationPage({ account, children }: PageProps) {
  return (
    <PageAccountProvider account={account}>
      <WideContent className="flex flex-col gap-8">{children}</WideContent>
    </PageAccountProvider>
  );
}

/** Back to the organisation picker. Wording depends on how many organisations the person has. */
export function AllOrganisationsLink({ count }: { count: number }) {
  return (
    <nav aria-label="Organisations" className="text-sm">
      <Link
        className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
        href={"/" as Route}
      >
        {count > 1 ? "All organisations" : "Your organisations"}
      </Link>
    </nav>
  );
}

/**
 * The only wording for a slug outside the person's list. It never says whether
 * the organisation exists, so a missing and a forbidden organisation look alike.
 */
export function NotGrantedOrganisation({ count }: { count: number }) {
  return (
    <>
      <AllOrganisationsLink count={count} />
      <section aria-labelledby="no-org-heading" className="space-y-2">
        <h1
          className="text-2xl font-semibold tracking-tight"
          id="no-org-heading"
        >
          No access to this organisation
        </h1>
        <p className="text-muted-foreground">
          Your Barrels HR access does not include this organisation. Choose one
          of your organisations instead.
        </p>
      </section>
    </>
  );
}
