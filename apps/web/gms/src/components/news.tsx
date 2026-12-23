import Image from "next/image";
import { PageHeader } from "@/components/page-header";
import type { ContentCollection } from "@/lib/cms";
import { fetchPublishedContent, isOptimizableImage } from "@/lib/cms";
import type { WeatherArticle } from "@/lib/editorial";
import { contentToArticle } from "@/lib/editorial";
import { cn } from "@/lib/utils";

/** Phones: the first story large, the rest as rows with a small picture. Tablets: cards, two across. */
function NewsCard({ lead, post }: { lead: boolean; post: WeatherArticle }) {
  return (
    <a
      className={cn(
        "border-gm-border bg-background rounded-gm-card flex overflow-clip border md:flex-col",
        lead && "flex-col"
      )}
      href={post.href}
    >
      <div
        className={cn(
          "bg-gm-surface relative shrink-0 overflow-clip md:aspect-video md:w-full",
          lead ? "aspect-video w-full" : "w-28"
        )}
      >
        <Image
          alt=""
          className="object-cover"
          fill
          sizes="100vw"
          src={post.imageUrl}
          unoptimized={!isOptimizableImage(post.imageUrl)}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1 p-3 md:gap-2 md:p-4">
        <p className="text-body-base text-gm-heading leading-body-base font-bold">
          {post.title}
        </p>
        <p
          className={cn(
            "text-body-sm text-gm-text-secondary leading-body-sm",
            !lead && "max-md:line-clamp-2"
          )}
        >
          {post.summary}
        </p>
        <p className="text-gm-blue-ink text-label leading-label">
          Published {post.published}
        </p>
      </div>
    </a>
  );
}

function DesktopNewsCard({ post }: { post: WeatherArticle }) {
  return (
    <a className="flex flex-col gap-4" href={post.href}>
      <div className="bg-gm-surface relative h-56 w-full shrink-0 overflow-hidden rounded-md">
        <Image
          alt=""
          className="object-cover"
          fill
          sizes="33vw"
          src={post.imageUrl}
          unoptimized={!isOptimizableImage(post.imageUrl)}
        />
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-gm-heading text-heading-sm leading-heading-sm font-bold">
          {post.title}
        </p>
        <p className="text-body-base text-gm-text-secondary leading-body-base">
          {post.summary}
        </p>
        <p className="text-body-sm text-gm-text-muted leading-body-sm font-semibold">
          Published {post.published}
        </p>
      </div>
    </a>
  );
}

function NewsCards({ posts }: { posts: readonly WeatherArticle[] }) {
  return (
    <>
      {/* Mobile: stacked equal cards */}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 md:gap-4 lg:hidden [&>*:first-child]:md:col-span-2">
        {posts.map((post, index) => (
          <NewsCard key={post.id} lead={index === 0} post={post} />
        ))}
      </div>

      {/* Desktop: flat image-led cards in equal columns */}
      <div className="hidden lg:grid lg:grid-cols-3 lg:gap-8">
        {posts.map((post) => (
          <DesktopNewsCard key={post.id} post={post} />
        ))}
      </div>
    </>
  );
}

/** The newest stories, for a page that is not the news list; nothing when there are none. */
export async function LatestStories({ count = 3 }: { count?: number }) {
  const { articles } = await fetchPublishedContent("stories");
  const posts = articles.slice(0, count).map(contentToArticle);
  return posts.length > 0 ? <NewsCards posts={posts} /> : null;
}

/** An editorial index: Stories by default, or report write-ups. */
export async function News({
  collection = "stories",
  description = "Stories from our atmosphere and ocean.",
  title = "Latest news",
  noun = "stories",
}: {
  collection?: ContentCollection;
  description?: string;
  noun?: string;
  title?: string;
} = {}) {
  const result = await fetchPublishedContent(collection);
  const posts = result.articles.map(contentToArticle);

  return (
    <section>
      <PageHeader description={description} title={title} />
      {result.status === "unavailable" && (
        <p role="status">
          {noun.charAt(0).toUpperCase() + noun.slice(1)} cannot be retrieved
          right now.
        </p>
      )}
      {result.status === "ok" && posts.length === 0 && (
        <p>No {noun} are published yet.</p>
      )}
      <NewsCards posts={posts} />
    </section>
  );
}
