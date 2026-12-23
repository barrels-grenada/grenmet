import { cn } from "@barrelsgd/ui/lib/utils";

/**
 * An airport's code drawn like the location sign on an airfield: yellow letters
 * and a yellow border on a dark board. A closed airport gets a plain outline.
 */
export function AirportSign({
  code,
  operational = true,
  className,
}: {
  readonly code: string;
  readonly operational?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "font-display inline-flex rounded-md p-1 text-2xl leading-none font-extrabold tracking-wide",
        operational
          ? "bg-gaa-navy-ink text-gaa-gold dark:ring-gaa-rule dark:ring-1"
          : "border-gaa-muted text-gaa-muted border",
        className
      )}
    >
      <span
        className={cn(
          "rounded-sm px-2.5 py-1.5",
          operational && "border-gaa-gold border-2"
        )}
      >
        {code}
      </span>
    </span>
  );
}
