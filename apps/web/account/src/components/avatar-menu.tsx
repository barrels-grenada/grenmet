"use client";

import { AccountMenu } from "@barrelsgd/ui/components/account-menu";
import { ThemeMenuItems } from "@barrelsgd/ui/components/theme-choice";
import {
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@barrelsgd/ui/components/ui/dropdown-menu";
import { initialsFor } from "@/lib/initials";

interface AvatarMenuProps {
  /** The account that "Sign out" is for: the one this page was drawn for. */
  readonly account: string;
  readonly email: string;
  readonly name: string | null;
  /** Same-origin photo URL, or null for the initials. */
  readonly photoSrc: string | null;
}

/**
 * The menu of every Barrels app, without the link to the account (this is it) and with
 * the theme choice (Light, Dark, System). "Sign out" is of this device; "Sign out
 * everywhere" is on the page "Your devices".
 */
export function AvatarMenu({
  account,
  email,
  name,
  photoSrc,
}: AvatarMenuProps) {
  return (
    <AccountMenu
      signOut={{ href: "/auth/logout", fields: { account } }}
      user={{
        email,
        imageUrl: photoSrc,
        initials: initialsFor(name, email),
        name,
      }}
    >
      <DropdownMenuSeparator />
      <DropdownMenuGroup>
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <ThemeMenuItems />
      </DropdownMenuGroup>
    </AccountMenu>
  );
}
