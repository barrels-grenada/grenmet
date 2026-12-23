import { EventIconsCredit } from "@barrelsgd/gms/components/event-icon";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertFacts, AlertTimes, LevelStrip } from "@/components/alert-card";
import { FeedStatus, Unreachable } from "@/components/feed-status";
import { PrintButton } from "@/components/print-button";
import { ShareAlertButton } from "@/components/share-alert-button";
import { formatWhen, isInForce, toAlertView } from "@/lib/alerts";
import { fetchAlert } from "@/lib/cap-api";
import { fetchEventIcons } from "@/lib/event-icons";

export const dynamic = "force-dynamic";

/** The alert's headline and summary for search results; the page itself is unchanged. */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const identifier = safeDecode(id);
  const result = await fetchAlert(identifier);
  const view =
    result.status === "ok" || result.status === "stale"
      ? toAlertView(result.data)
      : null;
  if (!view) {
    return { title: "Alert details" };
  }
  const description = view.description.replace(/\s+/gu, " ").trim();
  const path = `/alerts/${encodeURIComponent(identifier)}`;
  return {
    title: view.headline || view.event,
    description:
      description.length > 160
        ? `${description.slice(0, 157)}...`
        : description,
    alternates: { canonical: path },
    openGraph: {
      title: view.headline || view.event,
      url: path,
      type: "article",
    },
  };
}

export default async function AlertPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const identifier = safeDecode(id);
  const now = new Date();
  const iconsRequest = fetchEventIcons();
  const result = await fetchAlert(identifier);

  if (result.status === "not-found") {
    notFound();
  }
  if (result.status === "unavailable") {
    return <Unreachable />;
  }

  const alert = result.data;
  const baseView = toAlertView(alert, now);
  if (!baseView) {
    notFound();
  }
  // A replaced warning ended when its replacement was sent.
  const replacement = alert.replaced_by_identifier
    ? await fetchAlert(alert.replaced_by_identifier)
    : null;
  const replacementSent =
    replacement &&
    (replacement.status === "ok" || replacement.status === "stale")
      ? replacement.data.sent
      : null;
  const view = replacementSent
    ? { ...baseView, endedAt: replacementSent }
    : baseView;

  const icons = await iconsRequest;
  const ended = !isInForce(view, now);
  const xmlHref = `/feeds/alerts/${encodeURIComponent(view.identifier)}.xml`;

  return (
    <article className="space-y-5">
      <FeedStatus now={now} result={result} />
      <div className="rounded-gm-card border-gm-border overflow-hidden border">
        <LevelStrip ended={ended} icons={icons} view={view} />
        <div className="space-y-4 p-4">
          <h1 className="text-gm-heading text-heading-lg font-semibold">
            {view.headline}
          </h1>
          {ended ? (
            <p
              className="rounded-gm-card border-gm-border bg-gm-surface text-body-sm border p-3 font-semibold"
              role="status"
            >
              This alert is no longer in force.
              {alert.cancellation_reason
                ? ` Reason: ${alert.cancellation_reason}`
                : ""}
              {alert.replaced_by_identifier ? (
                <>
                  {" "}
                  Replaced by{" "}
                  <Link
                    className="text-gm-blue-ink underline"
                    href={`/alerts/${encodeURIComponent(alert.replaced_by_identifier)}`}
                  >
                    {alert.replaced_by_identifier}
                  </Link>
                  .
                </>
              ) : null}
            </p>
          ) : null}
          {view.status === "Actual" ? null : (
            <p className="text-body-sm font-semibold tracking-wide uppercase">
              {view.status} message, not a live warning
            </p>
          )}
          <AlertFacts view={view} />
          <AlertTimes view={view} />
          <p className="text-body-sm">
            <span className="text-gm-text-muted">Areas: </span>
            {view.areas.length > 0 ? view.areas.join("; ") : "Not specified"}
          </p>
          <AlertText
            description={view.description}
            forNow={!ended || view.msgType === "Cancel"}
            instruction={view.instruction}
          />
          <p className="text-body-sm text-gm-text-secondary">
            Issued by the Grenada Meteorological Service,{" "}
            {formatWhen(view.sent)} (Grenada time). Reference {view.identifier}.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4 print:hidden">
        <a
          className="text-body-sm text-gm-blue-ink font-medium underline"
          href={xmlHref}
        >
          CAP XML for this alert
        </a>
        <PrintButton />
        <ShareAlertButton
          path={`/alerts/${encodeURIComponent(identifier)}`}
          title={view.headline || view.event}
        />
        <Link className="text-body-sm text-gm-blue-ink underline" href="/">
          All active alerts
        </Link>
      </div>
      <EventIconsCredit
        catalogue={icons}
        className="text-body-sm text-gm-text-secondary"
      />
    </article>
  );
}

/**
 * What the alert says. The text of an ended warning is told as past, so nobody
 * follows old instructions; a Cancel message's own text is for now.
 */
function AlertText({
  description,
  forNow,
  instruction,
}: {
  description: string;
  forNow: boolean;
  instruction: string | null;
}) {
  return (
    <>
      <section aria-labelledby="what">
        <h2 className="text-gm-heading text-heading-sm font-semibold" id="what">
          {forNow ? "What is happening" : "What was expected"}
        </h2>
        <p className="text-body mt-1 whitespace-pre-line">{description}</p>
      </section>
      {instruction ? (
        <section aria-labelledby="do">
          <h2 className="text-gm-heading text-heading-sm font-semibold" id="do">
            {forNow ? "What to do" : "What the warning said to do"}
          </h2>
          <p className="text-body mt-1 whitespace-pre-line">{instruction}</p>
        </section>
      ) : null}
    </>
  );
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
