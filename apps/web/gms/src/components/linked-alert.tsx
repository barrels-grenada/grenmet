import { ShieldAlertIcon } from "lucide-react";
import Link from "next/link";
import {
  AsPartsChange,
  WhileKnown,
  WhilePartStatusKnown,
} from "@/components/in-force";
import { ReadOften } from "@/components/keep-current";
import { LevelHeading } from "@/components/level-heading";
import { fetchPublicAlert } from "@/lib/cap";
import { cn } from "@/lib/utils";
import type { WarningDetail } from "@/lib/warning-detail";
import {
  detailsAtEachChange,
  toWarningDetail,
  warningHref,
} from "@/lib/warning-detail";

const FRAME = "ui-card flex flex-col gap-2 p-4";

/**
 * An official warning attached to an editorial post. Its words come live from
 * the warning system; the CMS stores only its identifier. Status chips are
 * neutral, never hazard colours.
 */
export async function LinkedAlert({
  className,
  identifier,
}: {
  className?: string;
  identifier: string;
}) {
  const result = await fetchPublicAlert(identifier);
  if (result.status !== "ok") {
    return (
      <p className={cn(FRAME, className)} role="status">
        {result.status === "unavailable" && <ReadOften />}
        {result.status === "not-found"
          ? "The warning this post refers to is no longer published."
          : "The warning this post refers to can't be loaded right now."}{" "}
        <Link className="text-gm-blue-ink underline" href="/alerts">
          See alerts in effect
        </Link>
      </p>
    );
  }
  const now = new Date();
  const detail = toWarningDetail(result.alert, now);
  if (!detail) return null;
  const box = (shown: WarningDetail) => (
    <LinkedBox
      className={className}
      detail={shown}
      replaced={Boolean(result.alert.replaced_by_identifier)}
    />
  );
  const { later, unknownFrom } = detailsAtEachChange(result.alert, now);
  return (
    <AsPartsChange
      later={later.map((next) => ({
        from: next.from,
        shown: box(next.detail),
      }))}
      unknownFrom={unknownFrom}
    >
      {box(detail)}
    </AsPartsChange>
  );
}

function LinkedBox({
  className,
  detail,
  replaced,
}: {
  className?: string;
  detail: WarningDetail;
  replaced: boolean;
}) {
  // An All Clear warns of nothing: no word here may read as a warning in effect.
  const allClear = detail.level === "all-clear";
  const [now, later] = allClear
    ? ["All clear", "All clear from"]
    : ["In effect", "Starts"];
  const running = detail.startsLater ? `${later} ${detail.startsLater}` : now;
  const state = detail.ended ? "Ended" : running;
  const current = !(allClear || replaced || detail.ended || detail.startsLater);
  const chip = (
    <span className="bg-gm-surface-panel text-caption leading-caption rounded-full px-2 py-0.5 font-bold tracking-normal normal-case">
      {allClear && !replaced && !detail.ended ? (
        <WhileKnown over="All clear issued">{state}</WhileKnown>
      ) : (
        (replaced && "Replaced") || state
      )}
    </span>
  );
  const what = allClear ? "message" : "warning";
  // The box opens with one part. The others are named too: a warning to come must
  // never stand behind the words "All clear" alone.
  const others = replaced || detail.ended ? [] : detail.others;
  return (
    <aside
      aria-label={`Official ${what}: ${detail.event}`}
      className={cn(FRAME, className)}
    >
      <ReadOften />
      <p className="ui-kicker text-gm-heading flex flex-wrap items-center gap-2">
        <ShieldAlertIcon aria-hidden="true" className="size-4" />
        Official {what}
        {current ? <WhilePartStatusKnown>{chip}</WhilePartStatusKnown> : chip}
      </p>
      <p className="text-body-base text-gm-heading leading-body-base font-bold">
        {detail.headline}
      </p>
      {detail.areas.length > 0 && (
        <p className="text-body leading-body">{detail.areas.join(", ")}</p>
      )}
      {detail.expires && !detail.ended && !replaced && !allClear && (
        <p className="text-body-sm text-gm-text-secondary leading-body-sm">
          Until {detail.expires}
        </p>
      )}
      {others.length > 0 && (
        <div className="text-body-sm leading-body-sm flex flex-col gap-1">
          <p className="text-gm-heading font-semibold">
            This message also says:
          </p>
          <ul className="flex flex-col gap-1">
            {others.map((part) => (
              <li key={part.id}>
                <span className="font-semibold">
                  <LevelHeading level={part.level} />
                </span>
                : {part.headline}.{" "}
                {part.areas.length > 0
                  ? part.areas.join(", ")
                  : "Areas not stated"}
                {part.starts ? `, from ${part.starts}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}
      <Link
        className="text-body text-gm-blue-ink leading-body w-fit font-semibold underline"
        href={warningHref(detail.identifier) as never}
      >
        Read the {what}
      </Link>
    </aside>
  );
}
