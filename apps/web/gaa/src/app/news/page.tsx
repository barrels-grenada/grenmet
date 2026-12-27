import { notFound } from "next/navigation";
import { NewsList } from "@/components/news-list";
import { PageHeader } from "@/components/page-header";
import { getNews } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";
import { CONTACT } from "@/lib/site";

const title = "News";

export const metadata = pageMetadata({
  title,
  description: "News and announcements from the Grenada Airports Authority.",
  path: "/news",
});

export default function NewsPage() {
  if (!shown.news) {
    notFound();
  }
  return (
    <>
      <PageHeader title={title} />
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        <NewsList articles={getNews()} heading="h2" />
        <p className="text-gaa-muted border-gaa-rule mt-12 border-t pt-6">
          Media questions go to the Business Development and Corporate
          Communications Department:{" "}
          <a
            className="text-gaa-navy font-medium break-words underline underline-offset-4"
            href={`mailto:${CONTACT.communicationsEmail}`}
          >
            {CONTACT.communicationsEmail}
          </a>
          .
        </p>
      </div>
    </>
  );
}
