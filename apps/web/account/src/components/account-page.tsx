import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccountShell } from "@/components/account-shell";
import { PageAccountProvider } from "@/components/page-account";
import type { AccountSection } from "@/lib/account-sections";
import { getMyProfilePhotoOnce } from "@/lib/profile-photo-api";
import { profilePhotoSrc } from "@/lib/profile-photo-src";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

export type SecuritySection = "security" | "password" | "sessions";

const SECURITY_LINKS = [
  { href: "/security", label: "Security", section: "security" },
  { href: "/security/password", label: "Password", section: "password" },
  { href: "/security/sessions", label: "Your devices", section: "sessions" },
] as const;

const SUB_NAV_LINK =
  "inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline";

/** Secondary links between the security pages; the current one is `aria-current`. */
export function SecurityNav({ current }: { current: SecuritySection }) {
  return (
    <nav
      aria-label="Security sections"
      className="flex flex-wrap gap-x-4 text-sm"
    >
      {SECURITY_LINKS.map((link) => (
        <Link
          aria-current={link.section === current ? "page" : undefined}
          className={cn(SUB_NAV_LINK, link.section === current && "underline")}
          href={link.href}
          key={link.href}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}

interface AccountPageProps {
  readonly children: ReactNode;
  readonly current: AccountSection;
  readonly description?: string;
  /** Set on the security pages to show the secondary security links. */
  readonly securitySection?: SecuritySection;
  /** "Step 3 of 4", above the title, on a page that is part of a short series. */
  readonly step?: string;
  readonly title: string;
}

/**
 * The frame of every inner account page: the shell (left navigation, header
 * menus) and the page title. "Sign out" (every Barrels app, ADR-0017) is in
 * the avatar menu.
 */
export async function AccountPage({
  children,
  current,
  description,
  securitySection,
  step,
  title,
}: AccountPageProps) {
  // `proxy.ts` only checks that a cookie exists; an expired or revoked session
  // still reaches here, so send it to sign-in rather than show an empty header.
  const session = await requireSession();
  let photoSrc: string | null = null;
  try {
    const photo = await getMyProfilePhotoOnce(session.accessToken);
    photoSrc = photo ? profilePhotoSrc(photo.version) : null;
  } catch (error) {
    reportError(error, "account-header-photo");
  }
  return (
    <AccountShell
      account={session.userId}
      backToHome
      current={current}
      email={session.email}
      name={session.name}
      photoSrc={photoSrc}
    >
      <main
        className="mx-auto flex w-full max-w-3xl flex-col gap-8 py-4"
        id="main-content"
      >
        <header className="min-w-0 space-y-1">
          {step ? (
            <p className="text-muted-foreground text-sm font-semibold">
              {step}
            </p>
          ) : null}
          <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
            {title}
          </h1>
          {description ? (
            <p className="text-muted-foreground">{description}</p>
          ) : null}
        </header>
        {securitySection ? <SecurityNav current={securitySection} /> : null}
        <PageAccountProvider account={session.userId} key={session.userId}>
          {children}
        </PageAccountProvider>
      </main>
    </AccountShell>
  );
}
