"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { ArrowRight } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { isComplete } from "@/lib/progress";
import { useProgress } from "@/lib/use-progress";

export interface StartStep {
  readonly href: Route;
  readonly key: string;
  readonly title: string;
}

/** The one main action of a course page: the first lesson not yet done. */
export function CourseStart({ steps }: { steps: readonly StartStep[] }) {
  const progress = useProgress();
  const next = steps.find((step) => !isComplete(progress, step.key));
  const target = next ?? steps[0];
  if (!target) {
    return null;
  }
  const started = steps.some((step) => progress[step.key] !== undefined);
  let label = `Start with ${target.title}`;
  if (!next) {
    label = `All done. Go again from ${target.title}`;
  } else if (started) {
    label = `Continue with ${target.title}`;
  }
  return (
    <Button
      asChild
      className="h-auto max-w-full gap-2 rounded-full whitespace-normal"
      size="touch"
    >
      <Link href={target.href}>
        {label}
        <ArrowRight aria-hidden="true" data-icon="inline-end" />
      </Link>
    </Button>
  );
}
