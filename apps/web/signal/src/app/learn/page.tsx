import { EmptyState, PageIntro, StoryCard } from "@/components/editorial";
import { getCurrentArticles } from "@/lib/content";
import { GUIDE_PATHS, selectStories } from "@/lib/discovery";
import { IS_PREVIEW } from "@/lib/preview";
export const metadata = {
  title: "Guides & explainers",
  description:
    "Go a little deeper: Grenada Signal guides and explainers on the stories that matter.",
  alternates: { canonical: "/learn" },
};
export default function LearnPage() {
  const guides = selectStories(getCurrentArticles(), GUIDE_PATHS);
  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-8">
      <PageIntro
        eyebrow="Go a little deeper"
        title="Less jargon. More understanding."
      >
        <p>
          Guides and explainers that make a complicated subject easier to
          follow.
          {IS_PREVIEW
            ? " These sourced summaries are awaiting human editorial review."
            : null}
        </p>
      </PageIntro>
      {guides.length ? (
        <div className="border-signal-rule grid gap-10 border-t pt-8 md:grid-cols-2 lg:grid-cols-3">
          {guides.map((article) => (
            <StoryCard article={article} key={article.slug} />
          ))}
        </div>
      ) : (
        <EmptyState title="Our guides are on their way.">
          Explore the available topics in the meantime.
        </EmptyState>
      )}
    </div>
  );
}
