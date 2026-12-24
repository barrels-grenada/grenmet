/// <reference path="../assets/images.d.ts" />
// The PNG imports below need the ambient "*.png" declaration. A consuming
// app only gets that from next-env.d.ts, which its type-check script deletes,
// so carry the reference here: any app that imports Logo pulls it in too.
import { cn } from "@barrelsgd/ui/lib/utils";
import type { StaticImageData } from "next/image";
import Image from "next/image";
import icon from "../assets/logo/icon.png";
import iconWhite from "../assets/logo/icon-white.png";
import primaryNavy from "../assets/logo/primary-navy.png";
import primaryWhite from "../assets/logo/primary-white.png";
import submarkNavy from "../assets/logo/submark-navyblue.png";
import submarkWhite from "../assets/logo/submark-white.png";
import wordmarkNavy from "../assets/logo/wordmark-navy.png";
import wordmarkWhite from "../assets/logo/wordmark-white.png";

export type LogoVariant =
  | "primary"
  | "submark"
  | "wordmark"
  | "monogram"
  | "icon";

interface LogoAsset {
  readonly dark: StaticImageData;
  readonly light: StaticImageData;
}

// The one place the logo files are chosen: swap the files in ../assets/logo
// (or these lines) when vector artwork arrives. The artwork is official: its
// shapes and colours are never redrawn or recoloured in code. Each variant
// picks a version by the ground behind it (light or dark surfaces).
const PRIMARY: LogoAsset = { light: primaryNavy, dark: primaryWhite };

const LOGO_ASSETS: Record<LogoVariant, LogoAsset> = {
  primary: PRIMARY,
  // There is no short "mark plus GMS" version of the new logo yet, so the
  // compact slot shows the full lockup until the designer delivers one.
  monogram: PRIMARY,
  submark: { light: submarkNavy, dark: submarkWhite },
  wordmark: { light: wordmarkNavy, dark: wordmarkWhite },
  icon: { light: icon, dark: iconWhite },
};

interface LogoProps {
  readonly alt?: string;
  /**
   * Size/layout classes. The caller must constrain the size — e.g.
   * `className="h-7 w-auto"` for a lockup, `className="size-7"` for the icon.
   */
  readonly className?: string;
  readonly priority?: boolean;
  readonly sizes?: string;
  /** Which lockup to render. Defaults to the horizontal `primary` lockup. */
  readonly variant?: LogoVariant;
}

/**
 * Grenada Meteorological Service brand mark. Theme-aware: on dark surfaces the
 * white asset is shown via the `dark` class variant, with no client JS and no
 * hydration flash (both images render server-side; CSS hides the wrong one).
 */
export function Logo({
  variant = "primary",
  className,
  alt = "Grenada Meteorological Service",
  priority,
  sizes,
}: LogoProps) {
  const { light, dark } = LOGO_ASSETS[variant];

  if (light === dark) {
    return (
      <Image
        alt={alt}
        className={className}
        preload={priority}
        sizes={sizes}
        src={light}
      />
    );
  }

  return (
    <>
      <Image
        alt={alt}
        className={cn("dark:hidden", className)}
        preload={priority}
        sizes={sizes}
        src={light}
      />
      <Image
        alt={alt}
        className={cn("hidden dark:block", className)}
        preload={priority}
        sizes={sizes}
        src={dark}
      />
    </>
  );
}
