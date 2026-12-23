import { PageHeader } from "@/components/page-header";
import { ProductUpdateFeed } from "@/components/product-update-feed";
import { contentHref, fetchPublishedContent } from "@/lib/cms";
import { contentToArticle } from "@/lib/editorial";

export async function GmsNews() {
  const result = await fetchPublishedContent("desk-updates");
  const posts = result.articles.slice(0, 5).map((content) => ({
    id: content.id,
    title: content.title,
    href: contentHref(content),
    imageUrl: contentToArticle(content).imageUrl,
    summary: content.summary ?? content.body,
    issuedAt: new Intl.DateTimeFormat("sv-SE", {
      timeZone: "America/Grenada",
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(content.publishedAt ?? content.updatedAt)),
    paragraphs: [content.summary ?? content.body],
    source: "Grenada Meteorological Service",
  }));
  return (
    <>
      <PageHeader
        description="The latest updates from forecasters at the Grenada Meteorological Service."
        title="From the Desk"
      />
      {result.status === "unavailable" ? (
        <p role="status">News cannot be retrieved right now.</p>
      ) : (
        <ProductUpdateFeed mobileCarousel posts={posts} />
      )}
      {result.status === "ok" && !posts.length && (
        <p>No published articles are available.</p>
      )}
    </>
  );
}
