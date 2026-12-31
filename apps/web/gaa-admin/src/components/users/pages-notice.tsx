import { Button } from "@barrelsgd/ui/components/ui/button";
import type { PageGap } from "@/lib/read-pages";

function sentence(list: "roles" | "staff", gap: PageGap): string {
  if (gap === "failed") return `Not all ${list} could be loaded.`;
  if (gap === "capped") {
    return `There are too many ${list} to load here, so some are missing.`;
  }
  return `The ${list} list changed while it was loading, so some may be missing.`;
}

/** Says which lists are not whole, with a retry where a retry can help. */
export function PagesNotice({
  busy,
  gaps,
  onRetry,
}: {
  busy: boolean;
  gaps: ["roles" | "staff", PageGap | null][];
  onRetry: () => void;
}) {
  const message = gaps
    .map(([list, gap]) => gap && sentence(list, gap))
    .join(" ")
    .trim();
  const canRetry = gaps.some(([, gap]) => gap && gap !== "capped");
  return (
    <RetryNotice
      busy={busy && canRetry}
      message={message}
      onRetry={canRetry ? onRetry : undefined}
    />
  );
}

export function RetryNotice({
  busy,
  message,
  onRetry,
}: {
  busy: boolean;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {/* Clear the live region so even an identical result is announced. */}
      <p aria-atomic="true" role="alert">
        {busy ? null : message}
      </p>
      {busy ? (
        <span className="text-muted-foreground">Loading the list again.</span>
      ) : null}
      {onRetry && (
        <Button
          aria-disabled={busy}
          className="aria-disabled:opacity-50"
          onClick={() => {
            if (!busy) onRetry();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {busy ? "Loading…" : "Try again"}
        </Button>
      )}
    </div>
  );
}
