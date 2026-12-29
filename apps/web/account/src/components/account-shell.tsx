import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { SharedHeader } from "@barrelsgd/ui/components/shared-header";
import { ChevronLeft } from "@barrelsgd/ui/lib/icons";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccountLauncher } from "@/components/account-launcher";
import { AccountNav } from "@/components/account-nav";
import { AvatarMenu } from "@/components/avatar-menu";
import type { AccountSection } from "@/lib/account-sections";
import { LEGAL_LINKS } from "@/lib/account-sections";
import { helpHref } from "@/lib/app-gallery";

function FooterLinks({ className }: { readonly className?: string }) {
  return (
    <nav aria-label="Privacy, terms and help" className={className}>
      <ul className="text-muted-foreground flex flex-wrap gap-x-5 text-sm">
        {[...LEGAL_LINKS, { href: helpHref(), label: "Help" }].map((link) => (
          <li key={link.label}>
            <a
              className="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
              href={link.href}
            >
              {link.label}
            </a>
          </li>
        ))}
        <li>
          <PrivacyChoicesButton className="inline-flex min-h-11 cursor-pointer items-center underline-offset-4 hover:underline" />
        </li>
      </ul>
    </nav>
  );
}

interface AccountShellProps {
  /** The signed-in account's id; empty only where `menu` replaces the menu. */
  readonly account: string;
  /**
   * Shows the phone's "Account home" link. On by default everywhere but the
   * home section; inner pages that sit under Home (notifications, appearance,
   * delete my account) turn it on.
   */
  readonly backToHome?: boolean;
  readonly children: ReactNode;
  readonly current: AccountSection;
  readonly email?: string;
  /**
   * Replaces the launcher and avatar menu. Loading skeletons use it: they have
   * no session yet, but must keep the header and navigation where they will be.
   */
  readonly menu?: ReactNode;
  readonly name?: string | null;
  readonly photoSrc?: string | null;
}

/**
 * The frame of every signed-in account page, after the Google Account
 * pattern in Barrels' own look. Header: the "Barrels account" mark, the app
 * launcher and the avatar menu (theme, sign out). From `lg` a left navigation
 * with an icon tile per section and the footer links; on a phone there is no
 * sidebar, only a way back to the account home.
 */
export function AccountShell({
  account,
  backToHome,
  children,
  current,
  email = "",
  menu,
  name = null,
  photoSrc = null,
}: AccountShellProps) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col">
      <SharedHeader
        account={
          menu ?? (
            <AvatarMenu
              account={account}
              email={email}
              name={name}
              photoSrc={photoSrc}
            />
          )
        }
        apps={menu ? null : <AccountLauncher />}
        brand={{ kind: "account" }}
        renderLink={({ children, className, label }) => (
          <Link aria-label={label} className={className} href="/">
            {children}
          </Link>
        )}
      />
      <div className="flex flex-1 gap-6 px-4 pb-8 lg:px-6">
        <aside className="hidden w-64 shrink-0 lg:flex lg:flex-col lg:justify-between lg:pb-4">
          <AccountNav current={current} />
          <FooterLinks className="px-4" />
        </aside>
        <div className="min-w-0 flex-1">
          {(backToHome ?? current !== "home") ? (
            <Link
              className="text-muted-foreground hover:text-foreground mb-2 inline-flex min-h-11 items-center gap-1 text-sm font-medium lg:hidden"
              href="/"
            >
              <ChevronLeft aria-hidden="true" className="size-4" />
              Account home
            </Link>
          ) : null}
          {children}
          <FooterLinks className="mt-8 lg:hidden" />
        </div>
      </div>
    </div>
  );
}
