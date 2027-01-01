import type { CapAlertPublicView } from "@barrelsgd/api-client";
import { EventIconsCredit } from "@barrelsgd/gms/components/event-icon";
import { cancelledWarning } from "@barrelsgd/gms/warning-parts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertFacts, AlertTimes, LevelStrip } from "@/components/alert-card";
import { FeedStatus, Unreachable } from "@/components/feed-status";
import { PrintButton } from "@/components/print-button";
import { ShareAlertButton } from "@/components/share-alert-button";
import type { PartView } from "@/lib/alerts";
import {
  formatWhen,
  isAdviceForNow,
  isInForce,
  toAlertView,
  WARNING_LEVEL_SURFACE,
  warningLevelHeading,
} from "@/lib/alerts";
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
  const heading = headings(isAdviceForNow(view, now), view.msgType);
  // The advice of a Cancel message can count from later on.
  const adviceFrom =
    view.msgType === "Cancel" && view.startsLater
      ? ` from ${formatWhen(view.effective)}`
      : "";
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
          {ended ? <EndedNotice alert={alert} /> : null}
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
          {view.others.length > 0 ? (
            <p className="text-body-sm">
              <a
                className="text-gm-blue-ink inline-flex min-h-11 items-center font-semibold underline"
                href="#other-areas"
              >
                Other areas have their own level
              </a>
            </p>
          ) : null}
          <AlertText
            heading={{ ...heading, advice: `${heading.advice}${adviceFrom}` }}
            view={view}
          />
          <OtherAreas ended={ended} heading={heading} parts={view.others} />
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

/** Why it is over. A Cancel message gives its reason in its note, as the CAP file does. */
function EndedNotice({ alert }: { alert: CapAlertPublicView }) {
  const cancels = alert.msg_type === "Cancel";
  const reason = (cancels ? alert.note : alert.cancellation_reason)?.trim();
  const cancelled = cancelledWarning(alert);
  return (
    <p
      className="rounded-gm-card border-gm-border bg-gm-surface text-body-sm border p-3 font-semibold"
      role="status"
    >
      {cancels
        ? "This message cancels an earlier alert."
        : "This alert is no longer in force."}
      {reason ? ` Reason: ${reason}` : ""}
      {cancelled ? (
        <>
          {" "}
          <Link
            className="text-gm-blue-ink underline"
            href={`/alerts/${encodeURIComponent(cancelled)}`}
          >
            See the cancelled alert
          </Link>
        </>
      ) : null}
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
  );
}

interface Headings {
  advice: string;
  expect: string;
}

/**
 * The words above the text. What an ended warning said is told as past, so nobody
 * follows old instructions; the same goes for a Cancel message whose text is over.
 */
function headings(forNow: boolean, msgType: string): Headings {
  return forNow
    ? { advice: "What to do", expect: "What is happening" }
    : {
        advice: `What the ${msgType === "Cancel" ? "message" : "warning"} said to do`,
        expect: "What was expected",
      };
}

function AlertText({
  heading,
  view,
}: {
  heading: Headings;
  view: Pick<PartView, "description" | "instruction">;
}) {
  return (
    <>
      <section aria-labelledby="what">
        <h2 className="text-gm-heading text-heading-sm font-semibold" id="what">
          {heading.expect}
        </h2>
        <p className="text-body mt-1 whitespace-pre-line">{view.description}</p>
      </section>
      {view.instruction ? (
        <section aria-labelledby="do">
          <h2 className="text-gm-heading text-heading-sm font-semibold" id="do">
            {heading.advice}
          </h2>
          <p className="text-body mt-1 whitespace-pre-line">
            {view.instruction}
          </p>
        </section>
      ) : null}
    </>
  );
}

/** The other parts of the alert, each with its own level, times and advice. */
function OtherAreas({
  ended,
  heading,
  parts,
}: {
  ended: boolean;
  heading: Headings;
  parts: PartView[];
}) {
  if (parts.length === 0) {
    return null;
  }
  return (
    <section aria-labelledby="other-areas">
      <h2
        className="text-gm-heading text-heading-sm scroll-mt-24 font-semibold"
        id="other-areas"
      >
        Other areas
      </h2>
      <ul className="mt-2 space-y-3">
        {parts.map((part) => (
          <li
            className="rounded-gm-card border-gm-border space-y-2 border p-3"
            key={part.id}
          >
            <span
              className={`text-label inline-block rounded px-2 py-0.5 font-bold tracking-wide uppercase ${WARNING_LEVEL_SURFACE[part.level]}`}
            >
              {ended && part.level !== "all-clear" ? "Was " : ""}
              {warningLevelHeading(part.level)}
            </span>
            <h3 className="text-body font-semibold">{part.headline}</h3>
            <p className="text-body-sm">
              {part.areas.length > 0 ? part.areas.join("; ") : "Not specified"}
              {part.effective
                ? ` · ${part.expectedFrom ? "warning valid from" : "from"} ${formatWhen(part.effective)}`
                : ""}
              {part.expectedFrom
                ? ` · expected from ${formatWhen(part.expectedFrom)}`
                : ""}
              {part.expires ? ` · until ${formatWhen(part.expires)}` : ""}
            </p>
            <p className="text-body whitespace-pre-line">{part.description}</p>
            {part.instruction ? (
              <p className="text-body whitespace-pre-line">
                <strong>{heading.advice}:</strong> {part.instruction}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
