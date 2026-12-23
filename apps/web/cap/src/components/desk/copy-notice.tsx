import type { CapAlertPublic } from "@barrelsgd/api-client";

/** Above the editor right after copying: what this draft is, and what to look at. */
export function CopyNotice({
  status,
}: {
  readonly status: CapAlertPublic["status"];
}) {
  return (
    <p
      className="border-warning bg-warning-soft text-body-sm text-warning-soft-foreground mb-6 rounded-lg border p-3"
      role="status"
    >
      This is a copy with a new number. The original does not change. Times that
      were over are empty. Check the level, areas, times and text.
      {status === "Draft"
        ? " Its status is Draft: Actual makes it a real warning."
        : null}
    </p>
  );
}
