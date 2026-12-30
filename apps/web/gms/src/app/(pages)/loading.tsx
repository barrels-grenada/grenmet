import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";

/**
 * Shown instantly while the next page loads, so a tap or click gets visible
 * feedback before the server answers. Neutral shapes only: nothing here may read
 * as real content. It is at least one screen tall, so the footer is below the
 * fold both before and after the page arrives and never jumps out of view
 * (layout shift 0.11 on a phone, 0.40 on a desktop, /alerts/tsunami, #2430).
 */
export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading"
      className="min-h-svh space-y-6 pb-8"
      data-page-loading
      role="status"
    >
      {/* The band of the page header, so the top does not turn from white to navy. */}
      <div className="gm-band-end space-y-3 pt-2 pb-6 lg:pb-9">
        <Skeleton className="bg-gm-text-inverse/20 h-8 w-1/2" />
        <Skeleton className="bg-gm-text-inverse/20 h-4 w-2/3" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
        <Skeleton className="h-32" />
      </div>
    </div>
  );
}
