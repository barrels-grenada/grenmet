import { env } from "@/env";
import type { AppSlug } from "@/lib/apps";
import { APP_LABELS } from "@/lib/apps";
import {
  appsWithEntries,
  buildChangeIndex,
  filterEntries,
  NO_FILTERS,
} from "@/lib/changes";
import { getPosts } from "@/lib/content";
import { renderAppFeed } from "@/lib/feed";

// Posts are compiled at build time, so each app's feed is static.
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return appsWithEntries(buildChangeIndex(getPosts())).map((app) => ({ app }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ app: string }> }
): Promise<Response> {
  const { app } = await params;
  if (!Object.hasOwn(APP_LABELS, app)) {
    return new Response("Not found", { status: 404 });
  }
  const posts = getPosts();
  const entries = filterEntries(buildChangeIndex(posts), {
    ...NO_FILTERS,
    app,
  });
  return new Response(
    renderAppFeed(env.COMMIT_SITE_URL, app as AppSlug, posts, entries),
    { headers: { "content-type": "application/rss+xml; charset=utf-8" } }
  );
}
