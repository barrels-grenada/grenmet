import { warningLevelHeading } from "@barrelsgd/gms/warning-levels";
import { WhileKnown } from "@/components/in-force";
import type { WarningLevel } from "@/lib/warning-level";

/** The level in words. Without an answer an All Clear is only one that was issued. */
export function LevelHeading({ level }: { level: WarningLevel }) {
  const heading = warningLevelHeading(level);
  return level === "all-clear" ? (
    <WhileKnown over="All clear issued">{heading}</WhileKnown>
  ) : (
    heading
  );
}
