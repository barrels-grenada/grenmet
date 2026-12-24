import type { Route } from "next";
import Link from "next/link";
import type { EndedWarning } from "@/lib/warning-detail";
import { warningHref } from "@/lib/warning-detail";

/**
 * The explicit all-clear: warnings that ended in the last 24 hours, in the
 * grey "expired" pair, each stating how and when it ended. Renders nothing
 * when none have — an empty section would read as noise.
 */
export function EndedWarnings({ ended }: { ended: EndedWarning[] }) {
  if (ended.length === 0) {
    return null;
  }
  return (
    <ul className="flex flex-col gap-2">
      {ended.map((warning) => (
        <li key={warning.identifier}>
          <Link
            className="ui-card hover:border-gm-blue-ink flex flex-col gap-1 p-4 lg:p-5"
            href={warningHref(warning.identifier) as Route}
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="ui-kicker bg-gm-warning-grey-bg text-gm-warning-grey-fg rounded-full px-3 py-0.5">
                {warning.how === "cancelled" ? "Cancelled" : "Ended"}
              </span>
              <span className="text-body-base text-gm-heading leading-body-base font-bold">
                {warning.event}
              </span>
            </span>
            <span className="text-body text-gm-text-secondary leading-body">
              {warning.headline}
            </span>
            <span className="text-body-sm text-gm-text-secondary leading-body-sm">
              {warning.how === "cancelled" ? "Cancelled" : "Ended"}{" "}
              {warning.endedAt}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
