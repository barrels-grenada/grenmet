import type { ReportPart } from "@/components/report/report-contents";
import { ReportContents } from "@/components/report/report-contents";
import type { ReportState } from "@/lib/report-state";
import { REPORT_STATE_WORDS } from "@/lib/report-state";

/**
 * The bar that stays while a report is read: its name, then its parts. The name
 * waits behind the masthead, which carries it already, and comes out from under
 * it as the masthead leaves the screen. No script and nothing moves: the
 * negative margin is the height of that row plus the space between blocks.
 */
export function ReportBar({
  parts,
  state,
  title,
}: {
  parts: readonly ReportPart[];
  state: ReportState;
  title: string;
}) {
  return (
    <div className="sticky top-16 z-10 -mt-16 sm:-mt-17 lg:top-25 print:hidden">
      {/* The page's own heading says this already. */}
      <p
        aria-hidden="true"
        className="gm-band text-gm-text-inverse flex h-11 items-center justify-between gap-3"
      >
        <span className="font-gm-heading text-body-base leading-body-base truncate font-bold tracking-wide uppercase">
          {title}
        </span>
        <span className="text-body-sm leading-body-sm shrink-0 font-semibold">
          {REPORT_STATE_WORDS[state]}
        </span>
      </p>
      {parts.length > 2 && <ReportContents parts={parts} />}
    </div>
  );
}
