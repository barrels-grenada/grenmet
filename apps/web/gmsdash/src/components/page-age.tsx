"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { formatReadAt } from "@/lib/conditions";
import { usePageClock } from "@/lib/use-page-clock";

const OLD_AFTER_MS = 5 * 60_000;

/**
 * Says when an open page was read, once that is five minutes ago, with a button
 * to read it again. Nothing is asked without that press: a call by itself would
 * count as activity and keep an unattended screen signed in.
 *
 * It stays in sight at the bottom, above the phone tab bar and beside the
 * sidebar. The shell keeps room for it under the footer (`data-page-old`), so
 * the end of the page is never behind it.
 */
export function PageAge({ readAt }: Readonly<{ readAt: number }>) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const line = usePageClock(readAt, (now) =>
    now - readAt > OLD_AFTER_MS
      ? `This page was read at ${formatReadAt(readAt, now)}. The weather may have changed since.`
      : ""
  );
  return (
    <div
      className={
        line
          ? "bg-card fixed inset-x-4 bottom-20 z-20 flex items-center justify-between gap-4 rounded-md border px-4 py-3 shadow-lg md:right-6 md:bottom-4 md:left-auto md:w-md"
          : undefined
      }
      data-page-old={line ? "" : undefined}
      data-slot="page-age"
    >
      {/* Always here, so the line is read aloud once, when it comes. */}
      <p aria-live="polite" className="text-sm font-medium">
        {line}
      </p>
      {line ? (
        <Button
          className="min-h-11 px-4"
          onClick={() => startRefresh(() => router.refresh())}
          type="button"
        >
          {refreshing ? "Refreshing" : "Refresh"}
        </Button>
      ) : null}
    </div>
  );
}
