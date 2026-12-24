import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";

/**
 * Shown instantly while the weather page loads. Neutral shapes only: a warning
 * banner is never implied or hidden by this placeholder. It is at least one
 * screen tall, so the footer is below the fold both before and after the page
 * arrives and never jumps into view (layout shift, #2444).
 */
export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading"
      className="min-h-svh space-y-6"
      role="status"
    >
      <Skeleton className="h-64 w-full rounded-none sm:h-80" />
      <div className="ui-column grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
    </div>
  );
}
