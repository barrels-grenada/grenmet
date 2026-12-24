import { ArrowRightIcon } from "lucide-react";
import { HomeSection } from "@/components/home/home-section";
import type { TabNotes } from "@/components/home/tab-notes";
import { NOTE_KINDS } from "@/components/home/tab-notes";
import type { MediaItem } from "@/components/home/weather-now-panel";
import { WeatherNowPanel } from "@/components/home/weather-now-panel";
import { pictureStages } from "@/components/home/weather-now-stages";
import { RelatedLinkAnchor } from "@/components/related-link-anchor";
import { postedLabel } from "@/lib/clock";
import type { LivePost, RelatedLink } from "@/lib/cms";
import { fetchHomeContent, isSectionHidden, sectionWords } from "@/lib/cms";
import { mediaEmbed } from "@/lib/media-embed";
import { feedToCome, fetchSatelliteLatest } from "@/lib/satellite";

/** The link to show under a live post: its main link, else the first. */
function leadLink(post: LivePost): RelatedLink | null {
  const links = post.relatedLinks ?? [];
  return links.find((link) => link.isMain) ?? links[0] ?? null;
}

function UpdateItem({ post }: { post: LivePost }) {
  const link = leadLink(post);
  return (
    <li className="border-gm-border flex flex-col gap-1 border-t pt-3">
      <p className="text-body text-gm-heading leading-body flex flex-wrap items-baseline gap-x-2 font-bold">
        {post.title}
        {post.publishedAt && (
          <time
            className="text-body-sm text-gm-text-secondary leading-body-sm font-normal"
            dateTime={post.publishedAt}
          >
            {postedLabel(post.publishedAt)}
          </time>
        )}
      </p>
      {post.text && <p className="text-body leading-body">{post.text}</p>}
      {link && (
        <p className="text-body leading-body">
          <RelatedLinkAnchor link={link} />
        </p>
      )}
    </li>
  );
}

/** Video or audio posts whose links pass the allowlist, ready to play. */
function mediaItems(posts: LivePost[], kind: "video" | "audio"): MediaItem[] {
  return posts.flatMap((post) => {
    const embed = post.kind === kind ? mediaEmbed(kind, post.mediaUrl) : null;
    return embed
      ? [
          {
            id: post.id,
            title: post.title,
            text: post.text,
            posted: post.publishedAt ? postedLabel(post.publishedAt) : null,
            embed,
          },
        ]
      : [];
  });
}

const LIVE_FOR_MS = 3 * 86_400_000;
const MAX_UPDATES = 3;

/**
 * What still counts as live: a post with an end time until then (the feed drops
 * it after that), one without for three days. Three at most; more would push the
 * rest of the page down (owner, 23 Dec 2026).
 */
export function liveUpdates<
  T extends {
    expiresAt?: string | null;
    kind: string;
    publishedAt: string | null;
  },
>(posts: T[], now: Date = new Date()): T[] {
  return posts
    .filter(
      (post) =>
        post.kind === "update" &&
        (Boolean(post.expiresAt) ||
          (post.publishedAt !== null &&
            now.getTime() - Date.parse(post.publishedAt) <= LIVE_FOR_MS))
    )
    .slice(0, MAX_UPDATES);
}

/**
 * The Weather now panel (imagery tabs for FastAPI data; Audio and Video tabs
 * that play CMS live posts in place) beside a blog column: the duty
 * forecaster's note and quick updates, all CMS. The column never shows
 * issued weather data; with no current note it says so.
 */
export async function WeatherNow() {
  if (await isSectionHidden("weather-now")) return null;
  const [{ weatherNow, livePosts, settings }, pictures] = await Promise.all([
    fetchHomeContent(),
    fetchSatelliteLatest(),
  ]);
  const updates = liveUpdates(livePosts.posts);
  // The live list always shows, so an empty or unreachable feed is said, not hidden.
  const updatesNotice =
    livePosts.status === "unavailable"
      ? "Live updates cannot be retrieved right now."
      : "No live updates from GMS right now.";
  // The newest post for each imagery tab shows as a note under that tab.
  const notes: TabNotes = {};
  for (const kind of NOTE_KINDS) {
    const post = livePosts.posts.find((item) => item.kind === kind);
    if (post?.text)
      notes[kind] = {
        link: leadLink(post),
        title: post.title,
        text: post.text,
        posted: post.publishedAt ? postedLabel(post.publishedAt) : null,
      };
  }
  const note = weatherNow?.note;
  // The note's main related link (its CAP alert, when it has one), else the first.
  const noteLink =
    note?.relatedLinks?.find((link) => link.isMain) ??
    note?.relatedLinks?.[0] ??
    null;
  const words = sectionWords(settings, "weather-now", {
    kicker: "Live",
    title: "Weather now",
  });

  return (
    <HomeSection tone="surface" {...words}>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <WeatherNowPanel
          audio={mediaItems(livePosts.posts, "audio")}
          coming={{
            satellite: feedToCome(pictures, "satellite"),
            seas: feedToCome(pictures, "waves"),
            wind: feedToCome(pictures, "wind"),
          }}
          notes={notes}
          stages={pictureStages(pictures.images)}
          video={mediaItems(livePosts.posts, "video")}
        />
        <div className="border-gm-sky flex flex-col gap-3 border-l-3 pl-4">
          <p className="ui-kicker text-gm-text-muted">
            From the duty forecaster
            {note?.postedAt && (
              <span className="font-normal tracking-normal normal-case">
                {" "}
                · {postedLabel(note.postedAt)}
              </span>
            )}
          </p>
          <p className="text-body-base leading-body-base">
            {note?.text ?? "No note from the duty forecaster right now."}
          </p>
          {noteLink ? (
            <p className="text-body leading-body">
              <RelatedLinkAnchor link={noteLink} />
            </p>
          ) : (
            note?.alertUrl && (
              <a
                className="ui-tap text-body text-gm-blue-ink leading-body flex items-center gap-1 font-semibold hover:underline"
                href={note.alertUrl}
              >
                Read the alert
                <ArrowRightIcon aria-hidden="true" className="size-4" />
              </a>
            )
          )}
          <section aria-label="Live from GMS" className="mt-2">
            <h3 className="ui-kicker text-gm-text-muted mb-1">Live from GMS</h3>
            {updates.length > 0 ? (
              <ul className="flex flex-col gap-3">
                {updates.map((post) => (
                  <UpdateItem key={post.id} post={post} />
                ))}
              </ul>
            ) : (
              <p className="text-body leading-body" role="status">
                {updatesNotice}
              </p>
            )}
          </section>
        </div>
      </div>
    </HomeSection>
  );
}
