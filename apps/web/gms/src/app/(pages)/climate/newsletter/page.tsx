import { PageHeader } from "@/components/page-header";
import { LinkList } from "@/components/pages/link-list";
import { NewsletterSignup } from "@/components/pages/newsletter-signup";
import { PageSection } from "@/components/pages/page-section";
import { Prose } from "@/components/pages/prose";

export const metadata = {
  title: "GMS Weather Brief",
  description:
    "The GMS Weather Brief from the Grenada Meteorological Service: what it covers and how to receive it.",
};

export default function NewsletterPage() {
  return (
    <>
      <PageHeader
        description="A short daily email: weather alerts in effect, the forecast and posts from the desk."
        title="GMS Weather Brief"
      />
      <PageSection heading="What each issue covers">
        <Prose
          paragraphs={[
            "The GMS Weather Brief is a short daily email from the Grenada Meteorological Service. Each issue lists the weather alerts in effect, then a two-day forecast summary, then recent posts from the desk.",
            "It is sent only on days with news. In hurricane season it keeps to one forecast line and the most important posts. Alerts and forecasts come from the same official products as this website.",
          ]}
        />
      </PageSection>
      <PageSection heading="More climate information">
        <LinkList
          links={[
            {
              name: "Climate Bulletin",
              href: "/climate/monthly",
              description: "How last month compared with normal",
              meta: "Published monthly",
            },
            {
              name: "Seasonal outlook",
              href: "/climate/seasonal",
              description: "Rainfall and temperature for the months ahead",
              meta: "Published quarterly",
            },
            {
              name: "Drought monitoring",
              href: "/climate/drought",
              description: "Dry-spell status across the tri-island state",
              meta: "Updated during dry season",
            },
          ]}
        />
      </PageSection>
      <PageSection heading="Get it by email">
        <Prose
          paragraphs={[
            "A daily email, sent at 07:30 Grenada time on days with news: weather alerts in effect, a short forecast and posts from the desk. Nothing is sent until you confirm your address through the link we email you. You can stop at any time from any email.",
          ]}
        />
        <NewsletterSignup />
      </PageSection>
    </>
  );
}
