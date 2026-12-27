import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";
import type { ReactNode } from "react";
import { useId } from "react";
import type { SecuritySection } from "@/components/account-page";
import { SecurityNav } from "@/components/account-page";
import { AccountShell } from "@/components/account-shell";
import type { AccountSection } from "@/lib/account-sections";

/**
 * The loading frame of an inner account page. It draws the same shell as
 * `AccountPage` (header, left navigation, title block), so the page lands
 * without moving: the title and description are real text, and only what
 * waits on the server is a grey block sized like the content that replaces it.
 * It reads no session, so the header menus are placeholders.
 */
interface AccountPageSkeletonProps {
  readonly children: ReactNode;
  readonly current: AccountSection;
  readonly description?: string;
  /** Spoken to screen readers while the page loads, for example "your access". */
  readonly label: string;
  /** Set on the security pages, like `AccountPage`, to keep the secondary links. */
  readonly securitySection?: SecuritySection;
  readonly title: string;
}

export function AccountPageSkeleton({
  children,
  current,
  description,
  label,
  securitySection,
  title,
}: AccountPageSkeletonProps) {
  return (
    <AccountShell
      account=""
      backToHome
      current={current}
      menu={
        <>
          <Skeleton className="size-11 rounded-full" />
          <Skeleton className="size-11 rounded-full" />
        </>
      }
    >
      <main
        className="mx-auto flex w-full max-w-3xl flex-col gap-8 py-4"
        id="main-content"
      >
        <header className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {description ? (
            <p className="text-muted-foreground">{description}</p>
          ) : null}
        </header>
        <p className="sr-only" role="status">
          Loading {label}…
        </p>
        {securitySection ? <SecurityNav current={securitySection} /> : null}
        <div aria-busy="true" className="flex flex-col gap-8">
          {children}
        </div>
      </main>
    </AccountShell>
  );
}

/**
 * The heading and divided rows of a `SettingsSection`, with your own placeholder
 * rows. Without a `title` there is no heading, like a list that sits bare on the page.
 */
export function SkeletonGroup({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title?: string;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={title ? headingId : undefined}
      className="space-y-1"
    >
      {title ? (
        <h2 className="text-foreground text-lg font-semibold" id={headingId}>
          {title}
        </h2>
      ) : null}
      <div className="divide-border border-border divide-y border-b">
        {children}
      </div>
    </section>
  );
}

const ROW_KEYS = ["first", "second", "third", "fourth", "fifth"] as const;

/** The most rows `SkeletonSection` draws; a larger `rows` is capped to this. */
export const MAX_SKELETON_ROWS = ROW_KEYS.length;

/**
 * A titled group with `rows` placeholder rows (at most `MAX_SKELETON_ROWS`, five). Each row is as tall
 * as a `SettingsRow` with a title and one line of description (`py-5` around two
 * `text-sm` lines).
 */
export function SkeletonSection({
  rows,
  title,
}: {
  readonly rows: number;
  readonly title?: string;
}) {
  return (
    <SkeletonGroup title={title}>
      {ROW_KEYS.slice(0, rows).map((key) => (
        <div className="py-5" key={key}>
          <div className="space-y-1">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-5 w-2/3" />
          </div>
        </div>
      ))}
    </SkeletonGroup>
  );
}
