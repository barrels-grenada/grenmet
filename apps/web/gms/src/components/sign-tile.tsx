import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The ground of a sign, by what the sign stands for: sun and heat orange, rain
 * and health blue, wind and air pale, sea and growth sky, everything else navy
 * with an orange symbol. Orange is also close to a warning colour, so it colours
 * a small sign with its own symbol, never a box of words (docs/design/gms.md).
 */
export const SIGN_TONE = {
  sun: "bg-gm-icon-sun text-gm-navy",
  rain: "bg-gm-sky-mid text-gm-text-inverse",
  air: "bg-gm-cloud text-gm-navy",
  sea: "bg-gm-sky text-gm-navy",
  base: "bg-gm-navy text-gm-icon-sun",
} as const;

export type SignTone = keyof typeof SIGN_TONE;

/** A small square sign beside a name. The name says it, so the sign is silent. */
export function SignTile({
  className,
  Icon,
  tone = "base",
}: {
  className?: string;
  Icon: LucideIcon;
  tone?: SignTone;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-lg",
        SIGN_TONE[tone],
        className
      )}
    >
      <Icon className="size-4" />
    </span>
  );
}
