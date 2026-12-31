import {
  EventIcon,
  EventIconsCredit,
  eventIconFor,
} from "@barrelsgd/gms/components/event-icon";
import { cancelledWarning } from "@barrelsgd/gms/warning-parts";
import { TriangleAlertIcon } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  AsPartsChange,
  PartStatusNote,
  WhilePartStatusKnown,
} from "@/components/in-force";
import { LevelHeading } from "@/components/level-heading";
import { PageHeader } from "@/components/page-header";
import { PageSection } from "@/components/pages/page-section";
import { fetchPublicAlert } from "@/lib/cap";
import { fetchEventIcons } from "@/lib/event-icons";
import { cn } from "@/lib/utils";
import type { WarningDetail } from "@/lib/warning-detail";
import {
  detailsAtEachChange,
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
function WarningStrip({ detail }: { detail: WarningDetail }) {
  const issuedLevel = detail.level;
  const level = detail.ended ? "unknown" : issuedLevel;
  return (
    <div
      className={cn(
        "mb-8 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg px-4 py-3 lg:px-5",
        WARNING_LEVEL_SURFACE[level]
      )}
    >
      <span className="text-body-base leading-body-base flex items-center gap-3 font-bold">
        <TriangleAlertIcon aria-hidden="true" className="size-5 shrink-0" />
        {detail.ended ? (
          `${detail.ended === "cancelled" ? "Cancelled" : "Ended"}${detail.endedAt ? ` · ${detail.endedAt}` : ""}`
        ) : (
          <LevelHeading level={level} />
        )}
      </span>
      {detail.ended && !detail.cancels && (
        <span
          className={cn(
            "ui-kicker rounded px-2 py-0.5",
            WARNING_LEVEL_SURFACE[issuedLevel]
          )}
        >
          Was {warningLevelHeading(issuedLevel)}
        </span>
      )}
      {!detail.ended && (
        <span className="text-body-sm leading-body-sm">
          {detail.startsLater ? `Starts ${detail.startsLater} · ` : ""}
          {detail.severity === "Unknown" || detail.level === "all-clear"
            ? detail.certainty
            : `${detail.severity} severity · ${detail.certainty}`}
        </span>
      )}
    </div>
  );
}

/** On the page of a Cancel message: what it withdrew. */
function CancelledWarning({ identifier }: { identifier: string }) {
  return (
    <p className="text-body-base text-gm-text-primary leading-body-base mb-6">
      This message cancels an earlier warning.{" "}
      <Link
        className="text-gm-blue-ink font-semibold underline"
        href={warningHref(identifier) as Route}
      >
        See the cancelled warning
      </Link>
    </p>
  );
}

/**
 * The words above the text: what an ended warning said is not advice for now, and
 * neither is a Cancel message whose own text is over.
 */
function headings(detail: WarningDetail) {
  return detail.adviceForNow
    ? { advice: "What to do", expect: "What to expect" }
    : {
        advice: `What the ${detail.cancels ? "message" : "warning"} said to do`,
        expect: "What was expected",
      };
}

/**
 * When it counts. A Cancel message calls the hazard off, so its own end is only that
 * of its advice. An ended warning gives its times and claims nothing about now.
 */
function whenItCounts(
  detail: WarningDetail
): [term: string, value: string | null, current?: boolean][] {
  if (detail.cancels) {
    return [["Advice valid until", detail.expires]];
  }
  if (detail.ended) {
    return [
      ["From", detail.starts],
      ["Expected from", detail.expectedFrom],
      ["Until", detail.expires],
    ];
  }
  // Without a start it counts since it was issued. Beside the time from which the
  // weather is expected, "In effect now" reads as if that had begun.
  const sinceIssued = detail.expectedFrom ? null : "In effect now";
  return [
    ["Starts", detail.starts ?? sinceIssued, !detail.starts],
    ["Expected from", detail.expectedFrom],
    ["Until", detail.expires ?? "Until further notice"],
    ["How likely", detail.certainty],
  ];
}

/** The other parts of the warning, each with its own level, times and advice. */
function OtherAreas({ detail }: { detail: WarningDetail }) {
  if (detail.others.length === 0) return null;
  return (
    <div className="scroll-mt-24" id="other-areas">
      <PageSection heading="Other areas">
        <ul className="flex flex-col gap-4">
          {detail.others.map((part) => {
            const { level } = part;
            return (
              <li
                className="ui-note flex flex-col gap-2 p-4 lg:p-5"
                key={part.id}
              >
                <span
                  className={cn(
                    "ui-kicker self-start rounded px-2 py-0.5",
                    WARNING_LEVEL_SURFACE[level]
                  )}
                >
                  {detail.ended && level !== "all-clear" ? "Was " : ""}
                  <LevelHeading level={level} />
                </span>
                <h3 className="text-body-base text-gm-heading leading-body-base font-bold">
                  {part.headline}
                </h3>
                <p className="text-body-sm text-gm-text-secondary leading-body-sm">
                  {part.areas.length > 0
                    ? part.areas.join(", ")
                    : "Areas not stated"}
                  {part.starts ? ` · from ${part.starts}` : ""}
                  {part.expectedFrom
                    ? ` · expected from ${part.expectedFrom}`
                    : ""}
                  {part.expires ? ` · until ${part.expires}` : ""}
                </p>
                <p className="text-body-base text-gm-text-primary leading-body-base max-w-prose text-pretty whitespace-pre-line">
                  {part.whatToExpect}
                </p>
                {part.instruction && (
                  <p className="text-body-base text-gm-text-primary leading-body-base max-w-prose text-pretty whitespace-pre-line">
                    <strong>{headings(detail).advice}:</strong>{" "}
                    {part.instruction}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </PageSection>
    </div>
  );
}

/** Where, when and how likely. */
function WarningFacts({ detail }: { detail: WarningDetail }) {
  return (
    <dl className="ui-note grid gap-4 p-4 lg:p-5">
      {[
        [
          "Where",
          detail.areas.length > 0 ? detail.areas.join(", ") : "Not stated",
        ],
        ...whenItCounts(detail),
        ["Issued", detail.issued],
        ["Issued by", detail.sender],
      ].map(([term, value, current]) => {
        if (!value) return null;
        const fact = (
          <div key={term}>
            <dt className="ui-kicker text-gm-text-secondary">{term}</dt>
            <dd className="text-body-base text-gm-text-primary leading-body-base">
              {value}
            </dd>
          </div>
        );
        return current ? (
          <WhilePartStatusKnown key={term}>{fact}</WhilePartStatusKnown>
        ) : (
          fact
        );
      })}
    </dl>
  );
}

/** The whole text of the page, as it stands at one moment. */
function WarningText({
  detail,
  icons,
  previous,
}: {
  detail: WarningDetail;
  icons: Awaited<ReturnType<typeof fetchEventIcons>>;
  previous: WarningDetail | null;
}) {
  const heading = headings(detail);
  const eventIcon = eventIconFor(icons, detail.event);
  return (
    <>
      <PageHeader
        description={detail.headline}
        icon={<EventIcon className="size-9 shrink-0" icon={eventIcon} />}
        title={detail.event}
      />
      <PartStatusNote />

      {previous && (
        <p className="ui-note text-body text-gm-text-secondary leading-body mb-6 p-4 lg:p-5">
          Updated from {previous.event}
          {previous.issued ? `, issued ${previous.issued}` : ""}.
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

      {detail.others.length > 0 && (
        <p className="text-body-base leading-body-base -mt-4 mb-6">
          <a
            className="text-gm-blue-ink inline-flex min-h-11 items-center font-semibold underline"
            href="#other-areas"
          >
            Other areas have their own level
          </a>
        </p>
      )}

      {detail.cancellationReason && (
        <p className="ui-note text-body-base text-gm-text-primary leading-body-base mb-6 p-4 lg:p-5">
          Reason: {detail.cancellationReason}
        </p>
      )}

      {detail.cancelled && <CancelledWarning identifier={detail.cancelled} />}

      <div className="grid gap-8 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-12">
        <div>
          <PageSection heading={heading.expect}>
            <p className="text-body-base text-gm-text-primary leading-body-base max-w-prose text-pretty whitespace-pre-line">
              {detail.whatToExpect}
            </p>
          </PageSection>
          <PageSection
            heading={`${heading.advice}${detail.cancels && detail.startsLater ? ` from ${detail.startsLater}` : ""}`}
          >
            <p className="text-body-base text-gm-text-primary leading-body-base max-w-prose text-pretty whitespace-pre-line">
              {detail.instruction ??
                `No specific actions were issued with this ${detail.cancels ? "message" : "warning"}. Follow updates from the Grenada Meteorological Service and advice from NaDMA.`}
            </p>
          </PageSection>
          <OtherAreas detail={detail} />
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
        <p className="ui-note border-gm-risk-amber text-body text-gm-text-secondary leading-body p-4 lg:p-5">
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

  // One time for the text and for what changes later: else an end in between is in neither.
  const now = new Date();
  const detail = toWarningDetail(result.alert, now);
  if (!detail) {
    // A Cancel message without a text of its own: the cancelled warning says why.
    const cancelled = cancelledWarning(result.alert);
    if (cancelled) {
      redirect(warningHref(cancelled) as Route);
    }
    notFound();
  }
  const { updatedFrom } = await searchParams;
  const icons = await iconsRequest;
  const previous = updatedFrom ? await fetchPublicAlert(updatedFrom) : null;
  const previousDetail =
    previous?.status === "ok" &&
    previous.alert.replaced_by_identifier === result.alert.identifier
      ? toWarningDetail(previous.alert)
      : null;

  const text = (shown: WarningDetail) => (
    <WarningText detail={shown} icons={icons} previous={previousDetail} />
  );
  const { later, unknownFrom } = detailsAtEachChange(result.alert, now);
  return (
    <AsPartsChange
      later={later.map((next) => ({
        from: next.from,
        shown: text(next.detail),
      }))}
      noteInside
      unknownFrom={unknownFrom}
    >
      {text(detail)}
    </AsPartsChange>
  );
}
