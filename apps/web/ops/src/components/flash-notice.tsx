import type { Notice } from "@/lib/notice";

/** A form's outcome, shown whether or not the page's own read worked. */
export function FlashNotice({ notice }: { notice: Notice | null }) {
  return notice ? (
    <p
      className={`rounded-md border px-4 py-2 text-sm ${
        notice.good ? "border-primary" : "border-destructive"
      }`}
      role={notice.good ? "status" : "alert"}
    >
      {notice.text}
    </p>
  ) : null;
}
