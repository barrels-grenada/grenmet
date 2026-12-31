"use client";
import type { LucideIcon } from "lucide-react";
import {
  ArrowRightIcon,
  HeadphonesIcon,
  PlayIcon,
  SatelliteDishIcon,
  VideoIcon,
  WavesIcon,
  WindIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useId, useState } from "react";
import type { TabNotes } from "@/components/home/tab-notes";
import { NOTE_KINDS } from "@/components/home/tab-notes";
import { RelatedLinkAnchor } from "@/components/related-link-anchor";
import type { MediaEmbed } from "@/lib/media-embed";
import { cn } from "@/lib/utils";

/** One playable CMS live post, already checked against the host allowlist. */
export interface MediaItem {
  embed: MediaEmbed;
  id: string;
  /** Preformatted on the server so the client never formats dates. */
  posted: string | null;
  text: string | null;
  title: string;
}

/**
 * Every tab shows the same 16:9 stage as the video player, so switching tabs
 * never resizes the panel. A tab with nothing to show yet says so inside it.
 */
const STAGE = "aspect-video w-full rounded-gm-card bg-gm-navy";
const EMPTY_NOTICE = cn(
  STAGE,
  "border-gm-border text-body leading-body flex items-center justify-center border px-6 text-center"
);

type TabKey = "satellite" | "wind" | "seas" | "audio" | "video";
interface TabDef {
  href: string;
  Icon: LucideIcon;
  key: TabKey;
  label: string;
  /** Imagery tabs: FastAPI data. What the tab says when it has nothing to show. */
  pending?: string;
}

const TABS: [TabDef, ...TabDef[]] = [
  {
    key: "satellite",
    label: "Satellite",
    Icon: SatelliteDishIcon,
    href: "/weather/satellite",
    pending: "Satellite imagery is not available right now.",
  },
  {
    key: "wind",
    label: "Wind",
    Icon: WindIcon,
    href: "/weather/satellite#wind",
    pending: "Wind across Grenada is not available right now.",
  },
  {
    key: "seas",
    label: "Seas",
    Icon: WavesIcon,
    href: "/marine/sea-conditions",
    pending: "Sea conditions are not available right now.",
  },
  {
    key: "audio",
    label: "Audio",
    Icon: HeadphonesIcon,
    href: "/weather/audio",
  },
  { key: "video", label: "Video", Icon: VideoIcon, href: "/weather/video" },
];

/**
 * The big Weather now panel: five tabs that swap the panel in place, each
 * with a link to its full page. Imagery is FastAPI data; Audio and Video
 * play CMS live posts. Nothing loads from YouTube, Facebook or SoundCloud
 * until the reader asks: choosing a tab or an item, or pressing Play when the
 * panel opened on a media tab by itself.
 * Radar has no tab until a radar feed exists (owner, 1 Nov 2026).
 */
export function WeatherNowPanel({
  audio,
  coming = {},
  notes = {},
  stages = {},
  video,
}: {
  audio: MediaItem[];
  /** The words of a data tab whose feed has never sent anything, in place of `pending`. */
  coming?: Partial<Record<"satellite" | "seas" | "wind", string | null>>;
  notes?: TabNotes;
  /** What each data tab shows, drawn on the server; a tab without one says so. */
  stages?: Partial<Record<"satellite" | "seas" | "wind", React.ReactNode>>;
  video: MediaItem[];
}) {
  // Open on the first tab that has something to show (owner, 13 Nov 2026):
  // the live data leads, then audio or video when posted.
  const [tab, setTab] = useState<TabKey>(() => {
    const live = (["satellite", "wind", "seas"] as const).find(
      (key) => stages[key]
    );
    if (live) return live;
    if (audio.length > 0) return "audio";
    if (video.length > 0) return "video";
    return "satellite";
  });
  const [selected, setSelected] = useState<string | null>(null);
  // The provider's frame loads only after the reader asks for it: choosing a
  // tab, an item or the play button. Opening on a media tab never loads it.
  const [requested, setRequested] = useState(false);
  // Pressing Play moves the keyboard to the player that replaces the button.
  const [focusPlayer, setFocusPlayer] = useState(false);
  const baseId = useId();
  const active = TABS.find((item) => item.key === tab) ?? TABS[0];
  const items = { audio, video }[tab as "audio" | "video"] ?? [];
  const current = items.find((item) => item.id === selected) ?? items[0];
  const stage = stages[active.key as keyof typeof stages];
  const toCome = coming[active.key as keyof typeof coming];
  const note = (NOTE_KINDS as readonly string[]).includes(tab)
    ? notes[tab as (typeof NOTE_KINDS)[number]]
    : undefined;

  return (
    <div className="rounded-gm-card border-gm-border bg-gm-navy text-gm-text-inverse flex flex-col overflow-hidden border">
      {/* One equal column per tab on phones (no empty slot when a tab is added
          or removed), centred as a row from `sm` up (owner, 8 Nov 2026). */}
      <div
        aria-label="Weather now"
        className="relative isolate m-1 grid auto-cols-fr grid-flow-col sm:mx-auto sm:my-2 sm:w-[34rem] sm:max-w-full"
        role="tablist"
      >
        {/* The marked tab slides to the one that is chosen. */}
        <span
          aria-hidden="true"
          className="bg-gm-text-inverse/15 ring-gm-accent ease-ui-move absolute inset-y-0 left-0 -z-10 rounded-md ring-2 transition-transform duration-200 ring-inset motion-reduce:transition-none"
          style={{
            transform: `translateX(${TABS.indexOf(active) * 100}%)`,
            width: `${100 / TABS.length}%`,
          }}
        />
        {TABS.map(({ key, label, Icon }) => (
          <button
            aria-controls={`${baseId}-panel`}
            aria-selected={tab === key}
            className={cn(
              "text-caption leading-caption hover:bg-gm-text-inverse/10 sm:text-body sm:leading-body ui-press flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1.5 font-semibold sm:flex-row sm:gap-1.5 sm:px-3 sm:py-2 sm:whitespace-nowrap"
            )}
            id={`${baseId}-${key}`}
            key={key}
            onClick={() => {
              setTab(key);
              setSelected(null);
              setRequested(true);
            }}
            role="tab"
            type="button"
          >
            <Icon aria-hidden="true" className="size-4" />
            {label}
          </button>
        ))}
      </div>

      <div
        aria-labelledby={`${baseId}-${tab}`}
        className="bg-gm-navy-raised flex flex-col gap-3 p-3"
        id={`${baseId}-panel`}
        role="tabpanel"
      >
        {stage ??
          (active.pending && (
            <p className={EMPTY_NOTICE}>{toCome ?? active.pending}</p>
          ))}

        {!(active.pending || current) && (
          <p className={EMPTY_NOTICE}>
            No {tab === "video" ? "videos" : "audio"} posted yet.
          </p>
        )}

        {!active.pending && current && (
          <>
            {requested ? (
              <iframe
                allow="encrypted-media; picture-in-picture; fullscreen"
                className={STAGE}
                key={current.id}
                ref={(frame) => {
                  if (frame && focusPlayer) {
                    frame.focus();
                    setFocusPlayer(false);
                  }
                }}
                referrerPolicy="strict-origin-when-cross-origin"
                sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
                src={current.embed.src}
                title={current.title}
              />
            ) : (
              <button
                className={cn(
                  STAGE,
                  "border-gm-border text-body-base leading-body-base hover:bg-gm-navy-panel focus-visible:ring-gm-accent flex flex-col items-center justify-center gap-2 border px-6 text-center font-semibold outline-none focus-visible:ring-2"
                )}
                onClick={() => {
                  setRequested(true);
                  setFocusPlayer(true);
                }}
                type="button"
              >
                <PlayIcon aria-hidden="true" className="size-10" />
                Play: {current.title}
              </button>
            )}
            <div className="flex flex-col gap-1 px-1">
              <p className="text-body-base leading-body-base font-bold">
                {current.title}
                {current.posted && (
                  <span className="text-body-sm text-gm-text-inverse/80 leading-body-sm font-normal">
                    {" "}
                    · {current.posted}
                  </span>
                )}
              </p>
              {current.text && (
                <p className="text-body leading-body">{current.text}</p>
              )}
              {/* No "Open on YouTube/SoundCloud" link: the player itself plays
                  the item and opens it on the provider's site (owner, 8 Nov 2026). */}
            </div>
            {items.length > 1 && (
              <ul
                aria-label={tab === "video" ? "More videos" : "More audio"}
                className="border-gm-text-inverse/15 flex flex-col border-t"
              >
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      aria-current={item.id === current.id}
                      className={cn(
                        "text-body leading-body hover:bg-gm-text-inverse/10 active:bg-gm-text-inverse/15 flex w-full items-baseline justify-between gap-3 px-1 py-2 text-left",
                        item.id === current.id && "font-bold"
                      )}
                      onClick={() => {
                        setSelected(item.id);
                        setRequested(true);
                      }}
                      type="button"
                    >
                      {item.title}
                      {item.posted && (
                        <span className="text-body-sm text-gm-text-inverse/80 leading-body-sm">
                          {item.posted}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {note && (
          <div className="flex flex-col gap-1 px-1">
            <p className="text-body-base leading-body-base font-bold">
              {note.title}
              {note.posted && (
                <span className="text-body-sm text-gm-text-inverse/80 leading-body-sm font-normal">
                  {" "}
                  · {note.posted}
                </span>
              )}
            </p>
            <p className="text-body leading-body">{note.text}</p>
            {note.link && (
              <p className="text-body leading-body [&_a]:text-gm-accent">
                <RelatedLinkAnchor link={note.link} />
              </p>
            )}
          </div>
        )}

        <Link
          className="ui-tap text-body text-gm-accent leading-body flex w-fit items-center gap-1 px-1 font-semibold hover:underline"
          href={active.href as Route}
        >
          Open the full {active.label.toLowerCase()} page
          <ArrowRightIcon aria-hidden="true" className="size-4" />
        </Link>
      </div>
    </div>
  );
}
