"use client";

import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@barrelsgd/ui/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@barrelsgd/ui/components/ui/dropdown-menu";
import { cn } from "@barrelsgd/ui/lib/utils";
import { LogOut, UserRound } from "lucide-react";
import type { ReactNode } from "react";

/** The signed-in person, as the calling app read it from its own session. */
export interface AccountMenuUser {
  /** Left out where the page is only told a first name (`HeaderAccount`). */
  readonly email?: string;
  readonly imageUrl?: string | null;
  /**
   * Shown without a picture. Default: the first letter of the name. Empty: a plain
   * person icon, for an account without a name.
   */
  readonly initials?: string;
  readonly name?: string | null;
}

/** A link in the menu: another Barrels app, or a page of this one. */
export interface AccountMenuApp {
  readonly href: string;
  readonly label: string;
}

/**
 * Where "Sign out" goes: a URL the form POSTs to (the app's own `/auth/logout`)
 * or a Server Action. A static site has neither: `page` is a link to the sign-in
 * site's own page, which asks first. The menu signs nobody out itself.
 */
export type AccountMenuSignOut =
  | { readonly page: string }
  | {
      readonly href: string;
      /** Hidden fields the form carries: whose menu this is, so that an old page signs out nobody else. */
      readonly fields?: Readonly<Record<string, string>>;
    }
  | { readonly action: (formData: FormData) => void | Promise<void> };

interface SignedInProps {
  /** Left out in the account app itself. */
  readonly accountUrl?: string;
  readonly apps?: readonly AccountMenuApp[];
  /** What this app adds above "Sign out", such as the theme choice. */
  readonly children?: ReactNode;
  readonly className?: string;
  /** The person's own pages in this app, such as "My plans". */
  readonly links?: readonly AccountMenuApp[];
  readonly signInHref?: never;
  readonly signOut: AccountMenuSignOut;
  readonly user: AccountMenuUser;
}

interface SignedOutProps {
  readonly className?: string;
  readonly signInHref: string;
  readonly user: null;
}

export type AccountMenuProps = SignedInProps | SignedOutProps;

const SIGN_IN_CLASS =
  "border-border bg-background text-foreground inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border px-4 text-sm font-semibold focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none";

const TRIGGER_CLASS =
  "bg-muted inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none";

function displayName(user: AccountMenuUser): string {
  return user.name?.trim() || user.email || "";
}

/** The first character of the name, or of the email when there is no name. */
function initial(label: string): string {
  const first = Array.from(label.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

function SignOutLabel() {
  return (
    <>
      <LogOut aria-hidden="true" />
      Sign out
    </>
  );
}

function SignOutItem({ signOut }: { readonly signOut: AccountMenuSignOut }) {
  if ("page" in signOut) {
    return (
      <DropdownMenuItem className="min-h-11" render={<a href={signOut.page} />}>
        <SignOutLabel />
      </DropdownMenuItem>
    );
  }
  const action = "action" in signOut ? signOut.action : signOut.href;
  return (
    <form action={action} method="post">
      {Object.entries(("fields" in signOut && signOut.fields) || {}).map(
        ([field, value]) => (
          <input key={field} name={field} type="hidden" value={value} />
        )
      )}
      <DropdownMenuItem
        className="min-h-11"
        nativeButton
        onClick={(event) =>
          event.currentTarget.closest("form")?.requestSubmit()
        }
        render={<button type="button" />}
      >
        <SignOutLabel />
      </DropdownMenuItem>
    </form>
  );
}

/**
 * The small account menu every Barrels app shows in its corner. Signed out it
 * is a "Sign in" link; signed in it is an avatar button that opens a menu with
 * the person's name and email, a link to the Barrels account app, the apps list
 * and sign-out. Presentational only: the calling app reads the session, builds
 * the URLs from its own env and passes them in.
 */
export function AccountMenu(props: AccountMenuProps) {
  if (props.user === null) {
    return (
      <a className={cn(SIGN_IN_CLASS, props.className)} href={props.signInHref}>
        Sign in
      </a>
    );
  }

  const {
    accountUrl,
    apps = [],
    children,
    className,
    links = [],
    signOut,
    user,
  } = props;
  const name = displayName(user);
  const letter = user.initials ?? initial(name);
  // The visible initials are part of the name, so voice control finds the menu
  // (WCAG 2.5.3, #2633).
  const spoken = name.toLowerCase().startsWith(letter.toLowerCase())
    ? name
    : `${letter} ${name}`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Account menu for ${spoken}`}
        className={cn(TRIGGER_CLASS, className)}
        render={<button type="button" />}
      >
        <Avatar className="size-9">
          <AvatarImage
            alt=""
            referrerPolicy="no-referrer"
            src={user.imageUrl || undefined}
          />
          <AvatarFallback className="bg-primary text-primary-foreground text-sm font-semibold">
            {letter || <UserRound aria-hidden="true" className="size-5" />}
          </AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64 max-w-[calc(100vw-2rem)] min-w-0 motion-reduce:animate-none"
        sideOffset={8}
      >
        <div className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5">
          {user.name?.trim() ? (
            <p className="text-popover-foreground truncate text-sm font-semibold">
              {user.name.trim()}
            </p>
          ) : null}
          {user.email ? (
            <p
              className="text-muted-foreground truncate text-xs"
              title={user.email}
            >
              {user.email}
            </p>
          ) : null}
        </div>
        {accountUrl ? (
          <DropdownMenuItem
            className="bg-primary text-primary-foreground focus:bg-primary/90 focus:text-primary-foreground mt-1 min-h-11 justify-center font-semibold"
            render={<a href={accountUrl} />}
          >
            Manage your Barrels account
          </DropdownMenuItem>
        ) : null}
        {links.map((link) => (
          <DropdownMenuItem
            className="mt-1 min-h-11"
            key={link.href}
            render={<a href={link.href} />}
          >
            {link.label}
          </DropdownMenuItem>
        ))}
        {apps.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Your apps</DropdownMenuLabel>
              {apps.map((app) => (
                <DropdownMenuItem
                  className="min-h-11"
                  key={app.href}
                  render={<a href={app.href} />}
                >
                  {app.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        {children}
        <DropdownMenuSeparator />
        <SignOutItem signOut={signOut} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
