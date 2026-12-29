"use client";

/** Above a form that opened with what the person typed earlier. */
export function DraftNotice({
  children = "What you typed earlier is still here. Check it, then save.",
  onClear,
}: {
  readonly children?: string;
  readonly onClear: () => void;
}) {
  return (
    <div
      className="border-pwa-rule flex flex-wrap items-center justify-between gap-x-4 rounded-xl border-2 px-4 py-2 text-lg"
      role="status"
    >
      <p className="min-w-0 break-words">{children}</p>
      <button
        className="text-pwa-accent min-h-11 font-semibold"
        onClick={onClear}
        type="button"
      >
        Start again
      </button>
    </div>
  );
}
