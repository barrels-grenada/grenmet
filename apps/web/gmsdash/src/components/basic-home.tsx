import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type {
  ForecastPeriod,
  PublicWarning,
  PublicWarningLater,
  PublicWarnings,
} from "@barrelsgd/api-client";
import { LAND_FORECAST_KINDS } from "@barrelsgd/gms/products";
import {
  severityLevel,
  warningLevelHeading,
} from "@barrelsgd/gms/warning-levels";
import Link from "next/link";
import { OfficialProduct } from "@/components/official-product";
import { PageAge } from "@/components/page-age";
import { ValidUntil } from "@/components/valid-until";
import { formatLocal } from "@/lib/chart";
import { ALERTS_URL, FORECAST_URL } from "@/lib/weather-links";

interface BasicHomeProps {
  period: ForecastPeriod | null;
  readAt: number;
  warnings: PublicWarnings | null;
}

const link = "underline underline-offset-4";

/** The page asks nothing again, so it cannot say what is in effect after this end. */
const PERIOD_ENDED = (
  <p>
    This period has ended.{" "}
    <a className={link} href={ALERTS_URL}>
      Check the latest warnings
    </a>
  </p>
);

/** The page asks nothing again, so it cannot say that the warning did begin. */
const START_PASSED = (
  <p role="status">
    A warning was due to start.{" "}
    <a className={link} href={ALERTS_URL}>
      Check the latest warnings
    </a>
  </p>
);

/** What the line above the areas says: a level only for a live warning that has one. */
function kindOf(alert: PublicWarning): string {
  if (alert.status !== "Actual") return `${alert.status}: not a live warning`;
  // An outlook has no colour, whatever severity it carries.
  if (alert.product === "Outlook") return "Outlook";
  return warningLevelHeading(severityLevel(alert.severity));
}

function WarningCard({
  alert,
  readAt,
}: Readonly<{ alert: PublicWarning | PublicWarningLater; readAt: number }>) {
  const title = alert.headline || alert.event;
  return (
    <ValidUntil end={alert.expires} expired={PERIOD_ENDED} readAt={readAt}>
      <div className="bg-card space-y-1 rounded-md border p-4">
        <p className="text-sm font-semibold">{kindOf(alert)}</p>
        {/* Exercise and test messages have no page on the weather site. */}
        {alert.status === "Actual" ? (
          <a
            className={link}
            href={`${ALERTS_URL}/${encodeURIComponent(alert.identifier)}`}
          >
            {title}
          </a>
        ) : (
          <p>{title}</p>
        )}
        {alert.areas.length ? (
          <p className="text-sm">{alert.areas.join(", ")}</p>
        ) : null}
        {"starts" in alert ? (
          <p className="text-sm">
            Starts {formatLocal(Date.parse(alert.starts))}
          </p>
        ) : null}
        {alert.expires ? (
          <p className="text-muted-foreground text-sm">
            Until {formatLocal(Date.parse(alert.expires))}
          </p>
        ) : null}
      </div>
    </ValidUntil>
  );
}

const isLive = (alert: PublicWarning) => alert.status === "Actual";

function Warnings({
  warnings,
  readAt,
}: Readonly<Pick<BasicHomeProps, "warnings" | "readAt">>) {
  const alerts = warnings?.groups.flatMap((group) => group.alerts) ?? [];
  const later = warnings?.later ?? [];
  // CAP counts only actual warnings. Exercises and tests still need labels.
  const complete = warnings?.activeCount === alerts.filter(isLive).length;
  // The list can be up to 30 seconds old: a start may have passed on arrival too.
  const starts = later.filter(isLive).map((alert) => Date.parse(alert.starts));
  const firstStart = starts.length
    ? new Date(Math.min(...starts)).toISOString()
    : null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Warnings</h2>
      {warnings ? (
        <p className="text-muted-foreground text-sm">
          Checked {formatLocal(Date.parse(warnings.as_of))}
        </p>
      ) : null}
      {complete ? null : <p role="alert">Warnings unavailable.</p>}
      {complete && alerts.length === 0 ? (
        <ValidUntil end={firstStart} expired={START_PASSED} readAt={readAt}>
          <p role="status">
            {firstStart
              ? "No warning is in effect yet"
              : "No warnings in effect"}
          </p>
        </ValidUntil>
      ) : null}
      {alerts.map((alert) => (
        <WarningCard alert={alert} key={alert.identifier} readAt={readAt} />
      ))}
      {later.map((alert) => (
        <WarningCard
          alert={alert}
          key={`${alert.identifier} ${alert.starts}`}
          readAt={readAt}
        />
      ))}
      {!complete || later.length > 0 ? (
        <a className={link} href={ALERTS_URL}>
          Check warnings
        </a>
      ) : null}
    </section>
  );
}

function ForecastNotice({ message }: Readonly<{ message: string }>) {
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Forecast</h2>
      <p role="status">{message}</p>
      <a className={link} href={FORECAST_URL}>
        Check the forecast
      </a>
    </section>
  );
}

function Forecast({
  period,
  readAt,
}: Readonly<Pick<BasicHomeProps, "period" | "readAt">>) {
  const source = period?.source;
  if (
    !(
      period &&
      source &&
      LAND_FORECAST_KINDS.some((kind) => kind === source.kind)
    ) ||
    Date.parse(source.issued_at) > readAt ||
    Date.parse(source.published_at) > readAt ||
    Date.parse(period.valid_from) > readAt ||
    !period.details?.summary?.trim()
  ) {
    return <ForecastNotice message="Forecast unavailable." />;
  }
  return (
    <ValidUntil
      end={period.valid_to}
      expired={<ForecastNotice message="This forecast has expired." />}
      readAt={readAt}
    >
      <OfficialProduct
        issuedAt={source.issued_at}
        issuer="GMS"
        title="Forecast"
        validFrom={period.valid_from}
        validUntil={period.valid_to}
      >
        <p>{period.details.summary}</p>
      </OfficialProduct>
    </ValidUntil>
  );
}

export function BasicHome({
  period,
  readAt,
  warnings,
}: Readonly<BasicHomeProps>) {
  return (
    <>
      <PageHeader title="GMS Pro" />
      <Warnings readAt={readAt} warnings={warnings} />
      <Forecast period={period} readAt={readAt} />
      <p className="text-sm">
        Pro adds aviation forecasts and model guidance.{" "}
        <Link className={link} href="/access" prefetch={false}>
          Request access
        </Link>
      </p>
      <PageAge readAt={readAt} />
    </>
  );
}
