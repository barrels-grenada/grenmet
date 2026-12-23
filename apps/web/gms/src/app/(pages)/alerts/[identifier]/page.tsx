import {
  EventIcon,
  EventIconsCredit,
  eventIconFor,
} from "@barrelsgd/gms/components/event-icon";
import { TriangleAlertIcon } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { fetchPublicAlert, severityLevel } from "@/lib/cap";
import { fetchEventIcons } from "@/lib/event-icons";
import { cn } from "@/lib/utils";
import {
  cancelledWarnings,
  toWarningDetail,
  warningHref,
} from "@/lib/warning-detail";
import {
  WARNING_LEVEL_SURFACE,
  warningLevelHeading,
} from "@/lib/warning-level";

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ identifier: string }>;
  searchParams: Promise<{ updatedFrom?: string }>;
}

async function load(params: Props["params"]) {
  const { identifier } = await params;
  return fetchPublicAlert(decodeURIComponent(identifier));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await load(params);
  const detail = result.status === "ok" ? toWarningDetail(result.alert) : null;
  return detail
    ? { description: detail.headline, title: detail.event }
    : { title: "Warning" };
}

/**
 * The level strip: the issued colour while in force; grey "Ended" after. A Cancel
 * message has no level to name: its own is not that of the warning it withdrew.
 */
function WarningStrip({
  detail,
}: {
  detail: NonNullable<ReturnType<typeof toWarningDetail>>;
}) {
  const issuedLevel = severityLevel(detail.severity);
  const level = detail.ended ? "unknown" : issuedLevel;
  return (
    <div
      className={cn(
        "mb-8 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-4 py-3 lg:px-5",
        WARNING_LEVEL_SURFACE[level]
      )}
    >
      <span className="text-body-base leading-body-base flex items-center gap-2.5 font-bold">
        <TriangleAlertIcon aria-hidden="true" className="size-5 shrink-0" />
        {detail.ended
          ? `${detail.ended === "cancelled" ? "Cancelled" : "Ended"}${detail.endedAt ? ` · ${detail.endedAt}` : ""}`
          : warningLevelHeading(level)}
      </span>
      {detail.ended && !detail.cancels && (
        <span
          className={cn(
            "text-label leading-label rounded px-2 py-0.5 font-bold tracking-wider uppercase",
            WARNING_LEVEL_SURFACE[issuedLevel]
          )}
        >
          Was {warningLevelHeading(issuedLevel)}
        </span>
      )}
      {!detail.ended && (
        <span className="text-body-sm leading-body-sm">
          {detail.severity === "Unknown"
            ? detail.certainty
            : `${detail.severity} severity · ${detail.certainty}`}
        </span>
      )}
    </div>
  );
}

/** On the page of a Cancel message: what it withdrew. */
function CancelledWarnings({ identifiers }: { identifiers: string[] }) {
  if (identifiers.length === 0) return null;
  return (
    <p className="text-body-base text-gm-text-primary leading-body-base mb-6">
      This message cancels{" "}
      {identifiers.length === 1 ? "an earlier warning" : "earlier warnings"}.{" "}
      {identifiers.map((identifier, index) => (
        <Link
          className="text-gm-blue-ink mr-3 font-semibold underline"
          href={warningHref(identifier) as Route}
          key={identifier}
        >
          See the cancelled warning
          {identifiers.length > 1 ? ` (${index + 1})` : ""}
        </Link>
      ))}
    </p>
  );
}

/** The words above the text: what an ended warning said is not advice for now. */
function headings(detail: NonNullable<ReturnType<typeof toWarningDetail>>) {
  return detail.ended && !detail.cancels
    ? { advice: "What the warning said to do", expect: "What was expected" }
    : { advice: "What to do", expect: "What to expect" };
}

/** Where, when and how likely. A Cancel message calls the hazard off: no times. */
function WarningFacts({
  detail,
}: {
  detail: NonNullable<ReturnType<typeof toWarningDetail>>;
}) {
  return (
    <dl className="border-gm-border bg-gm-surface grid gap-4 rounded border p-4 lg:p-5">
      {[
        [
          "Where",
          detail.areas.length > 0 ? detail.areas.join(", ") : "Not stated",
        ],
        ...(detail.cancels
          ? []
          : [
              ["Starts", detail.starts ?? "In effect now"],
              ["Until", detail.expires ?? "Until further notice"],
              ["How likely", detail.certainty],
            ]),
        ["Issued", detail.issued],
        ["Issued by", detail.sender],
      ].map(([term, value]) =>
        value ? (
          <div key={term}>
            <dt className="text-gm-text-secondary text-label leading-label font-bold tracking-wide uppercase">
              {term}
            </dt>
            <dd className="text-body-base text-gm-text-primary leading-body-base">
              {value}
            </dd>
          </div>
        ) : null
      )}
    </dl>
  );
}

/**
 * One warning in the shape of the GMS content contract
 * (docs/operations/warning-ibf-framework.md §6): what is expected, what to do,
 * where, when, how likely — the Met Office / NWS "what, where, when, impacts"
 * structure, read from the public CAP feed.
 */
export default async function WarningPage({ params, searchParams }: Props) {
  // Started now so the icon request runs beside the warning request.
  const iconsRequest = fetchEventIcons();
  const result = await load(params);

  if (result.status === "not-found") {
    notFound();
  }
  if (result.status === "unavailable") {
    return (
      <>
        <PageHeader title="Warning" />
        <p className="border-gm-risk-amber bg-gm-surface text-body text-gm-text-secondary leading-body rounded border p-4 lg:p-5">
          This warning cannot be retrieved right now. This does not mean it has
          ended — check{" "}
          <Link className="text-gm-blue-ink underline" href="/alerts">
            warnings in effect
          </Link>{" "}
          or contact the Grenada Meteorological Service directly.
        </p>
      </>
    );
  }

  if (result.alert.replaced_by_identifier) {
    const from = encodeURIComponent(result.alert.identifier);
    redirect(
      `${warningHref(result.alert.replaced_by_identifier)}?updatedFrom=${from}` as Route
    );
  }

  const detail = toWarningDetail(result.alert);
  if (!detail) {
    // A Cancel message without a text of its own: the cancelled warning says why.
    const [cancelled] = cancelledWarnings(result.alert);
    if (cancelled) {
      redirect(warningHref(cancelled) as Route);
    }
    notFound();
  }
  const heading = headings(detail);

  const { updatedFrom } = await searchParams;
  const icons = await iconsRequest;
  const eventIcon = eventIconFor(icons, detail.event);
  const previous = updatedFrom ? await fetchPublicAlert(updatedFrom) : null;
  const previousDetail =
    previous?.status === "ok" &&
    previous.alert.replaced_by_identifier === result.alert.identifier
      ? toWarningDetail(previous.alert)
      : null;

  return (
    <>
      <PageHeader
        description={detail.headline}
        icon={<EventIcon className="size-9 shrink-0" icon={eventIcon} />}
        title={detail.event}
      />

      {previousDetail && (
        <p className="border-gm-border bg-gm-surface text-body text-gm-text-secondary leading-body mb-6 rounded border p-4 lg:p-5">
          Updated from {previousDetail.event}
          {previousDetail.issued ? `, issued ${previousDetail.issued}` : ""}.
        </p>
      )}

      {detail.status !== "Actual" && (
        <p
          className="border-gm-risk-red bg-gm-warning-yellow-bg text-body-base text-gm-warning-yellow-fg leading-body-base mb-6 rounded border-2 p-4 font-bold lg:p-5"
          role="alert"
        >
          Exercise — this message is marked {detail.status} and is part of a
          test, not a live warning. Take no protective action on its basis.
        </p>
      )}

      <WarningStrip detail={detail} />

      {detail.cancellationReason && (
        <p className="border-gm-border bg-gm-surface text-body-base text-gm-text-primary leading-body-base mb-6 rounded border p-4 lg:p-5">
          Reason: {detail.cancellationReason}
        </p>
      )}

      {detail.cancels && <CancelledWarnings identifiers={detail.cancels} />}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-12">
        <div>
          <PageSection heading={heading.expect}>
            <p className="text-body-base text-gm-text-primary leading-body-base max-w-prose text-pretty whitespace-pre-line">
              {detail.whatToExpect}
            </p>
          </PageSection>
          <PageSection heading={heading.advice}>
            <p className="text-body-base text-gm-text-primary leading-body-base max-w-prose text-pretty whitespace-pre-line">
              {detail.instruction ??
                `No specific actions were issued with this ${detail.cancels ? "message" : "warning"}. Follow updates from the Grenada Meteorological Service and advice from NaDMA.`}
            </p>
          </PageSection>
        </div>

        <aside>
          <WarningFacts detail={detail} />
          <ul className="text-body text-gm-blue-ink leading-body mt-4 flex flex-col gap-2">
            <li>
              <Link className="underline" href="/alerts">
                All warnings in effect
              </Link>
            </li>
            <li>
              <Link className="underline" href="/alerts/levels">
                How warning levels work
              </Link>
            </li>
          </ul>
        </aside>
      </div>
      <EventIconsCredit
        catalogue={eventIcon ? icons : null}
        className="text-body-sm text-gm-text-secondary leading-body-sm mt-8"
      />
    </>
  );
}
