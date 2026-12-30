import { BarrelsLockup } from "@barrelsgd/ui/components/barrels-lockup";
import type { SharedHeaderBrand } from "@barrelsgd/ui/lib/shared-header";
import {
  BRAND_MARK_BARS,
  headerBrandText,
  SIGN_IN_LABEL,
} from "@barrelsgd/ui/lib/shared-header";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { ReactNode } from "react";

interface SharedHeaderProps {
  /** The avatar menu when signed in. Takes the place of the Sign in link. */
  readonly account?: ReactNode;
  /** The app grid (`AppLauncher`). */
  readonly apps?: ReactNode;
  readonly brand: SharedHeaderBrand;
  readonly className?: string;
  /** Where the logo goes. */
  readonly homeHref?: string;
  /** Wraps the home link, for a framework link. Default: a plain anchor. */
  readonly renderLink?: (props: {
    children: ReactNode;
    className: string;
    href: string;
    label: string;
  }) => ReactNode;
  /** Shown as a Sign in link when there is no `account`. */
  readonly signInHref?: string;
}

const LINK_CLASS =
  "focus-visible:ring-ring text-foreground inline-flex min-h-11 items-center gap-2 rounded-md text-lg font-semibold tracking-tight focus-visible:ring-2 focus-visible:outline-none";

function BarrelsMark() {
  return (
    <svg
      aria-hidden="true"
      className="size-7 shrink-0"
      focusable="false"
      viewBox="0 0 48 48"
    >
      {BRAND_MARK_BARS.map(({ role, ...bar }) => (
        <rect
          className={role === "band" ? "fill-primary" : undefined}
          fill={role === "band" ? undefined : "currentColor"}
          key={bar.y}
          {...bar}
        />
      ))}
    </svg>
  );
}

/**
 * The Barrels shared header (ADR-0087, ecosystem shell): logo and wordmark on
 * the left, then the app grid and the avatar, or a Sign in link when nobody is
 * signed in. Presentational and server-renderable: the host passes the grid
 * and the avatar menu. Colours are design tokens, so it follows the device
 * theme. The static twin for barrels.gd is `renderSharedHeaderHtml`.
 */
export function SharedHeader({
  account,
  apps,
  brand,
  className,
  homeHref = "/",
  renderLink,
  signInHref,
}: SharedHeaderProps) {
  const text = headerBrandText(brand);
  const content = (
    <>
      {text.showLockup ? <BarrelsLockup /> : <BarrelsMark />}
      {text.name ? (
        <span className="flex min-w-0 flex-col leading-tight">
          <span
            className={
              text.showLockup ? "text-muted-foreground font-medium" : "truncate"
            }
          >
            {text.name}
          </span>
          {/* Not drawn between two flex lines, but without it the link reads
              "Bookingsfrom Barrels" where the text alone is used (axe). */}
          {text.caption ? " " : null}
          {text.caption ? (
            <span className="text-muted-foreground text-xs font-normal">
              {text.caption}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
  return (
    <header
      className={cn(
        "flex h-16 items-center justify-between gap-3 px-4 lg:px-6",
        className
      )}
      data-slot="shared-header"
    >
      {renderLink ? (
        renderLink({
          children: content,
          className: LINK_CLASS,
          href: homeHref,
          label: text.label,
        })
      ) : (
        <a aria-label={text.label} className={LINK_CLASS} href={homeHref}>
          {content}
        </a>
      )}
      <div className="flex items-center gap-1">
        {apps}
        {account ??
          (signInHref ? (
            <a
              className="focus-visible:ring-ring text-foreground hover:bg-muted inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none"
              href={signInHref}
            >
              {SIGN_IN_LABEL}
            </a>
          ) : null)}
      </div>
    </header>
  );
}
