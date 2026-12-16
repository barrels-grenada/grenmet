"use client";

import type { OpsPicture, PictureItemPublic } from "@barrelsgd/api-client";
import { useCallback, useEffect, useState } from "react";
import { QuickActions } from "@/components/quick-actions";
import {
  formatTime,
  isSevere,
  newestFirst,
  sectionTitle,
  WARNINGS_SECTION,
  warningsSection,
} from "@/lib/picture";

/** The warnings banner must show a new warning within 30 s (#3783): poll at half that. */
export const POLL_MS = 15_000;

interface NowViewProps {
  /** The writable logs and incident categories the forms offer. */
  choices?: {
    categories: readonly { id: string; name: string }[];
    logs: readonly { id: string; name: string }[];
  };
  initialNotice?: { good: boolean; text: string } | null;
  initialPicture: OpsPicture;
  /** The organisation's address segment, used for the polling route. */
  org: string;
  pollMs?: number;
}

function Banner({ items }: { items: readonly PictureItemPublic[] }) {
  if (items.length === 0) {
    return (
      <p className="text-muted-foreground rounded-md border px-4 py-3 text-sm">
        No active warnings
      </p>
    );
  }
  return (
    <ul aria-label="Active warnings" className="space-y-2">
      {newestFirst(items).map((item) => (
        <li
          className={`rounded-md border-l-8 px-4 py-3 ${
            isSevere(item.severity)
              ? "border-destructive bg-destructive/10"
              : "border-warning bg-warning/10"
          }`}
          key={item.id}
        >
          <p className="font-semibold">{item.title}</p>
          <p className="text-muted-foreground text-sm">
            {item.severity}, issued {formatTime(item.occurred_at)}
          </p>
        </li>
      ))}
    </ul>
  );
}

function Section({
  enabled,
  items,
  title,
}: {
  enabled: boolean;
  items: readonly PictureItemPublic[];
  title: string;
}) {
  return (
    <section aria-label={title} className="bg-card rounded-md border p-4">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {enabled ? null : (
        <p className="text-muted-foreground text-sm">Not switched on</p>
      )}
      {enabled && items.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nothing open</p>
      ) : null}
      {enabled && items.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {newestFirst(items).map((item) => (
            <li className="flex gap-3" key={item.id}>
              <span className="text-muted-foreground tabular-nums">
                {formatTime(item.occurred_at)}
              </span>
              <span>{item.title}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * The Now view: the warnings banner, then one card per section. It re-reads the
 * picture on a timer. A failed refresh keeps the last picture and says so, so a
 * stale screen never passes for a live one.
 */
export function NowView({
  choices,
  initialNotice,
  initialPicture,
  org,
  pollMs = POLL_MS,
}: NowViewProps) {
  const [picture, setPicture] = useState(initialPicture);
  const [lastGood, setLastGood] = useState(() => new Date());
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/picture/${encodeURIComponent(org)}`, {
        cache: "no-store",
      });
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      if (!response.ok) throw new Error(`status ${response.status}`);
      setPicture((await response.json()) as OpsPicture);
      setLastGood(new Date());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [org]);

  useEffect(() => {
    const timer = setInterval(refresh, pollMs);
    return () => clearInterval(timer);
  }, [refresh, pollMs]);

  const warnings = warningsSection(picture);

  return (
    <div className="space-y-4">
      {failed ? (
        <p
          className="border-warning rounded-md border px-4 py-2 text-sm"
          role="alert"
        >
          Could not refresh, showing the picture from{" "}
          {formatTime(lastGood.toISOString())}
        </p>
      ) : null}
      {warnings?.enabled ? (
        <div aria-live="polite">
          <Banner items={warnings.items} />
        </div>
      ) : null}
      <div className="grid gap-4 md:grid-cols-2">
        {picture.sections
          .filter((s) => s.key !== WARNINGS_SECTION)
          .map((s) => (
            <Section
              enabled={s.enabled}
              items={s.items}
              key={s.key}
              title={sectionTitle(s.key)}
            />
          ))}
      </div>
      {choices ? (
        <QuickActions
          categories={choices.categories}
          initialNotice={initialNotice}
          logs={choices.logs}
          onDone={refresh}
          org={org}
        />
      ) : null}
      {warnings && !warnings.enabled ? (
        <p className="text-muted-foreground text-sm">
          Aerodrome warnings are not switched on for this organisation.
        </p>
      ) : null}
    </div>
  );
}
