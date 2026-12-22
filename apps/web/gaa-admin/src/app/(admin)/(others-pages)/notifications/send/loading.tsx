import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";
import { PageHeader } from "@/components/layout/page-header";

export default function Loading() {
  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title="Send a notice" />
      <p className="text-muted-foreground text-sm" role="status">
        Loading recipients…
      </p>
      <Skeleton className="h-8 w-64 max-w-full" />
      <Skeleton className="h-8" />
      <Skeleton className="h-32" />
    </div>
  );
}
