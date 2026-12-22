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
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert">
        {gaps
          .map(([list, gap]) => gap && sentence(list, gap))
          .join(" ")
          .trim()}
      </p>
      {gaps.some(([, gap]) => gap && gap !== "capped") && (
        <Button
          disabled={busy}
          onClick={onRetry}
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
