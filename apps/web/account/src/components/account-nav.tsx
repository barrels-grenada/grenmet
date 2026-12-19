import { IconTile } from "@barrelsgd/ui/components/ui/icon-tile";
import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import type { AccountSection } from "@/lib/account-sections";
import { ACCOUNT_SECTIONS } from "@/lib/account-sections";

interface AccountNavProps {
  current: AccountSection;
}

/**
 * The left navigation (large screens): one row per section, each with its own
 * soft-coloured icon tile. The current one is a filled pill and is marked with
 * `aria-current`. Every row is at least 48 px tall.
 */
export function AccountNav({ current }: AccountNavProps) {
  return (
    <nav aria-label="Account" className="flex flex-col gap-1">
      {ACCOUNT_SECTIONS.map((link) => {
        const active = link.section === current;
        return (
          <Link
            aria-current={active ? "page" : undefined}
            className={cn(
              "focus-visible:ring-ring flex min-h-12 items-center gap-3 rounded-full py-1 pr-4 pl-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none",
              active
                ? "bg-primary text-primary-foreground"
                : "text-foreground hover:bg-muted"
            )}
            href={link.href}
            key={link.href}
          >
            <IconTile
              className="size-9 [&_svg]:size-4"
              icon={link.icon}
              tone={active ? "neutral" : link.tone}
            />
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
