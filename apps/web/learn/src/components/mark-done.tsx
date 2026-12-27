"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Check } from "lucide-react";
import {
  isComplete,
  readProgress,
  saveProgress,
  withoutResult,
  withResult,
} from "@/lib/progress";
import { useProgress } from "@/lib/use-progress";

/** A lesson with no questions: the learner says when it is done. */
export function MarkDone({ progressKey }: { progressKey: string }) {
  const done = isComplete(useProgress(), progressKey);
  const toggle = () => {
    const progress = readProgress();
    saveProgress(
      done
        ? withoutResult(progress, progressKey)
        : withResult(progress, progressKey, 100)
    );
  };
  return (
    <Button
      aria-pressed={done}
      className="gap-2 rounded-full"
      onClick={toggle}
      size="touch"
    >
      {done ? <Check aria-hidden="true" data-icon="inline-start" /> : null}
      Lesson done
    </Button>
  );
}
