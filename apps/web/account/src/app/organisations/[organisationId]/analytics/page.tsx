import type { AnalyticsDashboard } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccountPage } from "@/components/account-page";
import {
  noticeBoxClass,
  primaryButtonClass,
  secondaryButtonClass,
  textLinkClass,
} from "@/components/form-styles";
import { SettingsSection } from "@/components/settings-rows";
import { listMyOrganisations } from "@/lib/account-organisations";
import { getDashboard } from "@/lib/org-analytics";
import {
  eventLabel,
  parseDays,
  RANGE_DAYS,
  type RangeDays,
  rangeFor,
} from "@/lib/org-analytics-range";
import { classifyFailure, FAILURE_TEXT } from "@/lib/org-rewards-errors";
import { ORGANISATION_ID } from "@/lib/org-rewards-options";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";
import { setDashboardSwitchAction } from "./actions";

export const metadata: Metadata = {
  title: "Organisation analytics — Barrels",
};
export const dynamic = "force-dynamic";

const NOTICES: Record<string, string> = {
  failed: "That didn't work. Try again, or ask the team if it keeps happening.",
  off: "The dashboard is switched off. The counts already stored are kept.",
  on: "The dashboard is switched on. Counts appear after tonight's update.",
};

interface PageProps {
  params: Promise<{ organisationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function Explainer({
  children,
  title,
}: {
  readonly children: React.ReactNode;
  readonly title: string;
}) {
  return (
    <section aria-label={title} className="space-y-2 py-2">
      <h2 className="text-foreground text-base font-medium">{title}</h2>
      <div className="text-muted-foreground space-y-3 text-sm">{children}</div>
    </section>
  );
}

function SwitchForm({
  enabled,
  organisationId,
}: {
  readonly enabled: boolean;
  readonly organisationId: string;
}) {
  return (
    <form action={setDashboardSwitchAction}>
      <input name="organisation_id" type="hidden" value={organisationId} />
      {enabled ? null : <input name="enabled" type="hidden" value="on" />}
      <button
        className={enabled ? secondaryButtonClass : primaryButtonClass}
        type="submit"
      >
        {enabled ? "Switch the dashboard off" : "Switch the dashboard on"}
      </button>
    </form>
  );
}

function Totals({ dashboard }: { readonly dashboard: AnalyticsDashboard }) {
  if (dashboard.events.length === 0) {
    return (
      <p className="text-muted-foreground py-5 text-sm">
        No counts for these days yet. Counts are added once a night, so today
        appears tomorrow.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">
          Daily totals from {dashboard.start} to {dashboard.end}
        </caption>
        <thead>
          <tr className="border-border border-b">
            <th className="py-2 pr-4 font-medium" scope="col">
              What
            </th>
            <th className="py-2 pr-4 text-right font-medium" scope="col">
              Total
            </th>
            <th className="py-2 font-medium" scope="col">
              Busiest day
            </th>
          </tr>
        </thead>
        <tbody>
          {dashboard.events.map((item) => {
            const shown = item.days.filter(
              (entry): entry is { count: number; day: string } =>
                entry.count !== null
            );
            const busiest = [...shown].sort((x, y) => y.count - x.count)[0];
            const hidden = item.days.length - shown.length;
            const label = item.dimension_value
              ? `${eventLabel(item.event)} (${item.dimension_value})`
              : eventLabel(item.event);
            return (
              <tr
                className="border-border border-b"
                key={`${item.app}:${item.event}:${item.dimension_name}:${item.dimension_value}`}
              >
                <th className="py-2 pr-4 font-normal" scope="row">
                  {label}
                </th>
                <td className="py-2 pr-4 text-right tabular-nums">
                  {item.total}
                </td>
                <td className="text-muted-foreground py-2">
                  {busiest
                    ? `${busiest.day}: ${busiest.count}`
                    : "Fewer than 5 a day"}
                  {hidden > 0 && busiest
                    ? ` (${hidden} ${hidden === 1 ? "day" : "days"} with fewer than 5)`
                    : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

type Problem = "forbidden" | "not-entitled" | "unavailable";

async function loadDashboard(
  token: string,
  organisationId: string,
  days: RangeDays
): Promise<{ dashboard: AnalyticsDashboard | null; problem: Problem | null }> {
  try {
    const dashboard = await getDashboard(
      token,
      organisationId,
      rangeFor(days, new Date())
    );
    return { dashboard, problem: null };
  } catch (error) {
    const kind = classifyFailure(error);
    if (kind === "not-entitled" || kind === "forbidden") {
      return { dashboard: null, problem: kind };
    }
    reportError(error, "org-analytics-dashboard");
    return { dashboard: null, problem: "unavailable" };
  }
}

export default async function OrganisationAnalyticsPage({
  params,
  searchParams,
}: PageProps) {
  const { organisationId } = await params;
  if (!ORGANISATION_ID.test(organisationId)) notFound();
  const query = await searchParams;
  const days = parseDays(query.days);
  const session = await requireSession(
    `/organisations/${organisationId}/analytics`
  );
  const memberships = await listMyOrganisations(session.accessToken);
  const membership = memberships.find(
    (item) => item.organisation.id === organisationId
  );
  if (!membership) notFound();

  const canView = membership.role !== "member";
  const isOwner = membership.role === "owner";
  const switchNotice =
    NOTICES[typeof query.switch === "string" ? query.switch : ""];

  const { dashboard, problem } = canView
    ? await loadDashboard(session.accessToken, organisationId, days)
    : { dashboard: null, problem: null };

  return (
    <AccountPage
      current="organisations"
      description={`Daily totals for ${membership.organisation.name}. Counts only: this never shows what one person did.`}
      title="Organisation analytics"
    >
      <p>
        <Link className={textLinkClass} href="/organisations">
          Back to organisations
        </Link>
      </p>
      {switchNotice ? (
        <p className={noticeBoxClass} role="status">
          {switchNotice}
        </p>
      ) : null}
      {canView ? null : (
        <Explainer title="Owners and admins only">
          <p>
            Only an owner or admin of this organisation can see its analytics.
            Ask one of them to add you as an admin.
          </p>
        </Explainer>
      )}
      {problem === "not-entitled" ? (
        <Explainer title="The dashboard is switched off">
          {isOwner ? (
            <>
              <p>
                Switch it on to see your daily totals and download them as a
                spreadsheet. Barrels counts bookings and other business events,
                never one person's trail.
              </p>
              <SwitchForm enabled={false} organisationId={organisationId} />
            </>
          ) : (
            <p>
              An owner of this organisation switches the dashboard on. Ask them
              to open this page and do it.
            </p>
          )}
        </Explainer>
      ) : null}
      {problem === "forbidden" ? (
        <Explainer title="You can't see analytics right now">
          <p>
            Your role or this organisation's status doesn't allow it. A
            suspended organisation can't open its dashboard.
          </p>
        </Explainer>
      ) : null}
      {problem === "unavailable" ? (
        <Explainer title="Analytics isn't available">
          <p>{FAILURE_TEXT.unavailable}</p>
        </Explainer>
      ) : null}
      {dashboard ? (
        <SettingsSection title={`Last ${days} days`}>
          <nav aria-label="Range">
            <ul className="flex flex-wrap gap-x-4 gap-y-2 py-2 text-sm">
              {RANGE_DAYS.map((option) => (
                <li key={option}>
                  {option === days ? (
                    <span aria-current="page" className="font-medium">
                      {option} days
                    </span>
                  ) : (
                    <Link
                      className={textLinkClass}
                      href={`/organisations/${organisationId}/analytics?days=${option}`}
                    >
                      {option} days
                    </Link>
                  )}
                </li>
              ))}
              <li>
                <a
                  className={textLinkClass}
                  download
                  href={`/api/organisations/${organisationId}/analytics/export?days=${days}`}
                >
                  Download as CSV
                </a>
              </li>
            </ul>
          </nav>
          <Totals dashboard={dashboard} />
          <p className="text-muted-foreground py-2 text-xs">
            Days with fewer than {dashboard.small_count_threshold} are not shown
            one by one, to keep small numbers private. They are added up in the
            total when they reach {dashboard.small_count_threshold} together.
          </p>
          {isOwner ? (
            <SwitchForm enabled organisationId={organisationId} />
          ) : null}
        </SettingsSection>
      ) : null}
    </AccountPage>
  );
}
