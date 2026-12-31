import type { Route } from "next";
import Link from "next/link";
import { BUTTON, LINK } from "@/components/report-frame";
import { readServiceRights } from "@/lib/service-rights";

const WIDE = "w-full justify-center sm:w-auto";

/** The one button to report something, for the first pages of Operations. */
export function ReportLink({ quiet = false }: { quiet?: boolean }) {
  return (
    <Link
      className={`${quiet ? LINK : BUTTON} ${WIDE}`}
      href={"/tickets/new" as Route}
    >
      Report something
    </Link>
  );
}

/**
 * The same on the Now view, which is the first page of somebody with one organisation.
 * It is quiet, because there the picture leads. Nothing while tickets are off.
 */
export async function ReportCard() {
  if (!(await readServiceRights())?.tickets) return null;
  return (
    <section
      aria-label="Tickets"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
    >
      <p>Is something broken, missing or unclear? Tell the team that helps.</p>
      <ReportLink quiet />
    </section>
  );
}
