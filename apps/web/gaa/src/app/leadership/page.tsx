import { cn } from "@barrelsgd/ui/lib/utils";
import { FormattedDate } from "@/components/formatted-date";
import { PageHeader } from "@/components/page-header";
import { SplitSection } from "@/components/split-section";
import { getPage } from "@/lib/content";
import { pageMetadata } from "@/lib/metadata";

const page = getPage("leadership");

export const metadata = pageMetadata({
  title: page.title,
  description: page.lead,
  path: "/leadership",
});

export default function LeadershipPage() {
  return (
    <>
      <PageHeader lead={page.lead} title={page.title} />
      <div className="divide-gaa-rule divide-y">
        {page.groups.map((group) => (
          <SplitSection key={group.name} title={group.name}>
            <p className="max-w-prose text-lg leading-relaxed">{group.intro}</p>
            {group.people.length > 0 && page.asOf ? (
              <>
                <ul className="mt-8 grid gap-x-10 gap-y-7 sm:grid-cols-2">
                  {group.people.map((person, index) => (
                    // The first person of each group leads it.
                    <li
                      className={cn(index === 0 && "sm:col-span-2")}
                      key={person.name}
                    >
                      <p
                        className={cn(
                          "font-display text-gaa-navy font-bold break-words",
                          index === 0 ? "text-2xl" : "text-lg"
                        )}
                      >
                        {person.name}
                      </p>
                      <p className="text-gaa-muted mt-0.5">{person.role}</p>
                    </li>
                  ))}
                </ul>
                <p className="text-gaa-muted mt-8 text-sm">
                  As of <FormattedDate date={page.asOf} />
                </p>
              </>
            ) : null}
          </SplitSection>
        ))}
      </div>
    </>
  );
}
