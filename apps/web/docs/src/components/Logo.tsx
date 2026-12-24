import { cn } from "@barrelsgd/ui/lib/utils";
import { MonogramMark } from "./logo-marks";

export function Logo({
  className,
}: {
  readonly className?: string;
  readonly variant?: "monogram";
}) {
  return (
    <MonogramMark
      alt="Grenada Meteorological Service"
      className={cn("gm-logo", className)}
    />
  );
}
