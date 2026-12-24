import { PageHeader } from "@barrelsgd/admin-kit/components/page-header";
import type { ForecastPeriod, PublicWarnings } from "@barrelsgd/api-client";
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

function Warnings({
  warnings,
  readAt,
}: Readonly<Pick<BasicHomeProps, "warnings" | "readAt">>) {
  const alerts = warnings?.groups.flatMap((group) => group.alerts) ?? [];
  // CAP counts only actual warnings. Exercises and tests still need labels.
  const complete =
    warnings?.activeCount ===
    alerts.filter((alert) => alert.status === "Actual").length;
  const later = Boolean(warnings?.later?.length);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Warnings</h2>
      {warnings ? (
        <p className="text-muted-foreground text-sm">
          Checked {formatLocal(Date.parse(warnings.as_of))}
        </p>
      ) : null}
      {complete ? null : <p role="alert">Warnings unavailable.</p>}
      {complete && alerts.length === 0 && !later ? (
        <p role="status">No warnings in effect</p>
      ) : null}
      {alerts.map((alert) => (
        <ValidUntil
          end={alert.expires}
          expired={
            <a className={link} href={ALERTS_URL}>
              Warning expired. Check warnings
            </a>
          }
          key={alert.identifier}
          readAt={readAt}
        >
          <div className="bg-card space-y-1 rounded-md border p-4">
            <a
              className={link}
              href={`${ALERTS_URL}/${encodeURIComponent(alert.identifier)}`}
            >
              {alert.status === "Actual" ? null : (
                <strong>{alert.status}</strong>
              )}{" "}
              {alert.headline || alert.event}
            </a>
            <p className="text-sm">
              {warningLevelHeading(severityLevel(alert.severity))}
              {alert.areas.length ? ` · ${alert.areas.join(", ")}` : ""}
            </p>
            {alert.expires ? (
              <p className="text-muted-foreground text-sm">
                Until {formatLocal(Date.parse(alert.expires))}
              </p>
            ) : null}
          </div>
        </ValidUntil>
      ))}
      {!complete || later ? (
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
