import { Button } from "@barrelsgd/ui/components/ui/button";
import { MdxContent } from "@/components/mdx-content";
import { PageHeader } from "@/components/page-header";
import { SplitSection } from "@/components/split-section";
import { getPage } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";
import { CONTACT } from "@/lib/site";

const page = getPage("careers");

export const metadata = pageMetadata({
  title: page.title,
  description: page.lead,
  path: "/careers",
});

export default function CareersPage() {
  const { positions } = page;
  return (
    <>
      <PageHeader lead={page.lead} title={page.title} />
      <SplitSection title="Positions">
        {positions.length === 0 ? (
          <p className="max-w-prose leading-relaxed">
            There are no positions on this website at the moment.
          </p>
        ) : (
          <>
            <ul className="divide-gaa-rule divide-y">
              {positions.map((position) => (
                <li
                  className="py-5 first:pt-0"
                  key={`${position.title} ${position.airport}`}
                >
                  <h3 className="font-display text-gaa-navy text-xl font-bold">
                    {position.title}
                  </h3>
                  <p className="mt-1">{position.airport}</p>
                  <p className="text-gaa-muted mt-0.5 text-sm">
                    {position.areas.join(", ")}
                  </p>
                </li>
              ))}
            </ul>
            <p className="bg-gaa-mist mt-4 max-w-prose rounded-xl p-5 leading-relaxed">
              No closing dates are given for these positions. Ask us if a
              position is still open before you apply.
            </p>
          </>
        )}
      </SplitSection>
      <div className="border-gaa-rule border-t">
        <SplitSection title="Ask about working here">
          <MdxContent code={page.body} />
          <Button asChild className="mt-6" size="touch">
            <a href={`mailto:${CONTACT.email}`}>Email {CONTACT.email}</a>
          </Button>
        </SplitSection>
      </div>
    </>
  );
}
