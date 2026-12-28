"use client";

import { CircleCheck } from "lucide-react";
import { isComplete } from "@/lib/progress";
import { useProgress } from "@/lib/use-progress";

/** "6 min" before a lesson is tried, then the best result. */
export function LessonStatus({
  minutes,
  progressKey,
}: {
  minutes: number;
  progressKey: string;
}) {
  const progress = useProgress();
  const best = progress[progressKey];
  if (isComplete(progress, progressKey)) {
    return (
      <span className="text-foreground inline-flex items-center gap-1.5 font-semibold">
        <CircleCheck aria-hidden="true" className="text-success size-4" />
        Done
      </span>
    );
  }
  return <span>{best === undefined ? `${minutes} min` : `Best ${best}%`}</span>;
}

/** "3 of 9 done" for a whole course. */
export function CourseStatus({
  label,
  progressKeys,
}: {
  label: string;
  progressKeys: readonly string[];
}) {
  const progress = useProgress();
  const done = progressKeys.filter((key) => isComplete(progress, key)).length;
  return (
    <span>
      {done === 0
        ? `${progressKeys.length} ${label}`
        : `${done} of ${progressKeys.length} ${label} done`}
    </span>
  );
}
