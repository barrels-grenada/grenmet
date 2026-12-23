import { Button } from "@barrelsgd/ui/components/ui/button";
import { errorStatus } from "@/lib/aviationmet/warnings";

interface DeskList {
  data: unknown;
  error: unknown;
  isError: boolean;
}

/**
 * What a desk shows when one of its lists cannot be read: nothing without rows or
 * without access ("failed", "denied"). Rows that could not be read again stay
 * ("stale"), and with them a form that is being filled in.
 */
export function listTrouble(
  lists: DeskList[]
): "denied" | "failed" | "stale" | null {
  const failed = lists.find((list) => list.isError);
  if (!failed) return null;
  if (errorStatus(failed.error) === 403) return "denied";
  return lists.every((list) => list.data) ? "stale" : "failed";
}

export function StaleNotice({
  onRetry,
  trouble,
}: {
  onRetry: () => void;
  trouble: ReturnType<typeof listTrouble>;
}) {
  if (trouble !== "stale") return null;
  return (
    <div className="flex flex-wrap items-center gap-2" role="alert">
      <p className="text-muted-foreground text-sm">
        The lists could not be read again and may be out of date.
      </p>
      <Button onClick={onRetry} size="sm" type="button" variant="outline">
        Try again
      </Button>
    </div>
  );
}
