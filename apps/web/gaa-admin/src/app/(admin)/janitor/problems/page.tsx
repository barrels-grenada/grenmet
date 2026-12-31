import { Button } from "@barrelsgd/ui/components/ui/button";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { NeedsAccess } from "@/components/access/needs-access";
import { JanitorHeader } from "@/components/janitorial/portal";
import { ProblemDesk } from "@/components/janitorial/problem-desk";
import { PageRouteTabs } from "@/components/layout/page-tabs";
import {
  getJanitorialAccess,
  getJanitorialCatalogue,
  getJanitorialProblems,
  getJanitorialStaff,
} from "@/db/janitorial/queries";
import {
  OPEN_PER_PAGE,
  pageParam,
  problemStatusParam,
  problemsHref,
  SORTED_PER_PAGE,
  toProblemViews,
} from "@/lib/janitorial/problems";

export const metadata: Metadata = {
  title: "Janitorial problems",
  description: "Problems reported by cleaners and visitors, new and sorted.",
};

export const dynamic = "force-dynamic";

export default async function JanitorProblemsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const status = problemStatusParam(params.status);
  const perPage = status === "open" ? OPEN_PER_PAGE : SORTED_PER_PAGE;
  const page = pageParam(params.page, perPage);
  const selectedId =
    typeof params.problem === "string" && params.problem !== ""
      ? params.problem
      : null;
  // Failures propagate to (admin)/error.tsx, which reports them and offers retry.
  const access = await getJanitorialAccess();
  if (!access.canView) {
    return (
      <NeedsAccess
        ask="Ask a Janitorial administrator for a janitorial role. Field staff use the janitor app."
        module="Janitor"
      />
    );
  }
  if (!access.canManageShifts) {
    return (
      <NeedsAccess
        ask="Problem reports are for cleaning supervisors. Ask a Janitorial administrator for the right to manage shifts."
        module="Janitor problems"
      />
    );
  }
  const [reports, catalogue, people] = await Promise.all([
    // One more than shown, to know whether there is an older page. Open reports
    // come as many at a time as the API gives, so new ones stay together.
    getJanitorialProblems({
      limit: perPage + 1,
      offset: (page - 1) * perPage,
      status,
    }),
    getJanitorialCatalogue(),
    getJanitorialStaff(),
  ]);
  const shown = reports.slice(0, perPage);
  const older = shown.length < reports.length;

  return (
    <div className="space-y-6">
      <JanitorHeader
        crumbs={[{ href: "/janitor", label: "Janitorial" }]}
        title="Problems"
      >
        What cleaners and visitors reported in your buildings.
      </JanitorHeader>

      <PageRouteTabs
        aria-label="Problems"
        // On a phone an opened report has the screen to itself.
        className={selectedId ? "hidden lg:flex" : undefined}
        items={[
          {
            href: problemsHref({ status: "open" }),
            label: "Open",
            value: "open",
          },
          {
            href: problemsHref({ status: "resolved" }),
            label: "Sorted",
            value: "resolved",
          },
        ]}
        value={status}
      />

      <ProblemDesk
        now={new Date().toISOString()}
        page={page}
        partial={page > 1 || older}
        problems={toProblemViews(shown, catalogue.buildings, people.staff)}
        selectedId={selectedId}
        status={status}
      />

      {page > 1 || older ? (
        <nav aria-label="Pages" className="flex flex-wrap gap-2">
          {page > 1 ? (
            <Button
              className="min-h-11 lg:min-h-0"
              render={<Link href={problemsHref({ page: page - 1, status })} />}
              size="sm"
              variant="outline"
            >
              <ChevronLeft data-icon="inline-start" />
              Newer
            </Button>
          ) : null}
          {older ? (
            <Button
              className="min-h-11 lg:min-h-0"
              render={<Link href={problemsHref({ page: page + 1, status })} />}
              size="sm"
              variant="outline"
            >
              Older
              <ChevronRight data-icon="inline-end" />
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
