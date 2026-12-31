import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";

/** A title and some lines of text while the next page loads. */
export default function Loading() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading"
      className="max-w-[68ch] space-y-4"
      role="status"
    >
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
    </div>
  );
}
