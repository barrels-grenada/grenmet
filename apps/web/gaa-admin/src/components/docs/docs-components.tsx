import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@barrelsgd/ui/components/ui/card";
import { cn } from "@barrelsgd/ui/lib/utils";
import { ArrowRight } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { docsCollections } from "@/lib/docs/chapters";
import { docsHref } from "@/lib/docs/pages";

// The components the MDX content may use. They take the place of the ones the
// old docs host (apps/web/docs) rendered, with this app's semantic tokens.

type LinkProps = Omit<ComponentPropsWithoutRef<typeof Link>, "href"> & {
  href?: string;
};

/** Markdown links: internal paths move under /docs. */
export function DocsLink({ href = "#", ...props }: LinkProps) {
  const target = docsHref(href);
  if (target.startsWith("/")) {
    return <Link href={target as Route} {...props} />;
  }
  return (
    <a
      href={target}
      {...(props as ComponentPropsWithoutRef<"a">)}
      rel="noopener noreferrer"
    />
  );
}

export function DocsButton({
  href,
  arrow,
  variant = "default",
  children,
}: {
  arrow?: "right";
  children: ReactNode;
  href: string;
  variant?: "default" | "link" | "outline";
}) {
  return (
    <Link
      className={cn(buttonVariants({ variant }), "no-underline")}
      href={docsHref(href) as Route}
    >
      {children}
      {arrow === "right" && <ArrowRight aria-hidden="true" />}
    </Link>
  );
}

/** A wide table scrolls in its own box instead of widening the page. */
export function Table(props: ComponentPropsWithoutRef<"table">) {
  return (
    <div className="overflow-x-auto print:overflow-visible">
      <table {...props} />
    </div>
  );
}

/** Decorative band behind a page title. */
export function HeroPattern() {
  return (
    <div
      aria-hidden="true"
      className="from-primary/10 via-accent/10 absolute inset-x-0 top-0 -z-10 h-40 bg-linear-to-b to-transparent"
    />
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <div className="border-border bg-muted text-foreground my-6 rounded-lg border p-4 text-sm">
      {children}
    </div>
  );
}

function Section({
  id,
  title,
  children,
}: {
  children: ReactNode;
  id: string;
  title: string;
}) {
  return (
    <section className="not-prose my-10">
      <h2
        className="text-foreground border-b pb-2 text-lg font-semibold"
        id={id}
      >
        {title}
      </h2>
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {children}
      </div>
    </section>
  );
}

function LinkCard({
  href,
  name,
  description,
  action,
}: {
  action: string;
  description: string;
  href: string;
  name: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{name}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="mt-auto">
        <Link
          className="text-primary text-sm font-medium underline-offset-4 hover:underline"
          href={docsHref(href) as Route}
        >
          {action}
          <span className="sr-only">: {name}</span>
        </Link>
      </CardContent>
    </Card>
  );
}

const guides = [
  {
    href: "/objectives",
    name: "Objectives",
    description:
      "Review the overall goals and expected outcomes of the hurricane plan.",
  },
  {
    href: "/forecast-for-season",
    name: "Forecast for season",
    description:
      "Review the seasonal outlook and planning assumptions used for readiness.",
  },
  {
    href: "/useful-terms-definitions",
    name: "Useful terms and definitions",
    description:
      "Use a shared vocabulary to keep coordination and communications consistent.",
  },
  {
    href: "/special-operating-procedures/met-department",
    name: "Special operating procedures",
    description:
      "See the special operating procedures defined for the Met Department.",
  },
];

/** The front page's list of collections, each with its chapters. */
function Collections() {
  return (
    <div className="not-prose my-8 grid gap-4 sm:grid-cols-2">
      {docsCollections().map((collection) => (
        <Card key={collection.title}>
          <CardHeader>
            <CardTitle className="text-base">{collection.title}</CardTitle>
            <CardDescription>{collection.summary}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col items-start justify-between gap-3">
            <ul className="text-sm">
              {collection.chapters.map((chapter) => (
                <li key={chapter.title}>
                  <Link
                    className="text-primary inline-block py-1.5 underline-offset-4 hover:underline"
                    href={(chapter.items[0]?.href ?? collection.href) as Route}
                  >
                    {chapter.title}
                  </Link>
                </li>
              ))}
            </ul>
            <DocsButton arrow="right" href={collection.href} variant="link">
              Read document
              <span className="sr-only">: {collection.title}</span>
            </DocsButton>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function Guides({ catalogue = false }: { catalogue?: boolean }) {
  if (catalogue) {
    return <Collections />;
  }
  return (
    <Section id="plan-chapters" title="Plan chapters">
      {guides.map((guide) => (
        <LinkCard action="Read more" key={guide.href} {...guide} />
      ))}
    </Section>
  );
}

const libraries = [
  {
    href: "/messages",
    name: "Forecasts and bulletins",
    description:
      "Prepare a draft, review the preview and check the published issue.",
  },
  {
    href: "/conversations",
    name: "CAP alerts",
    description:
      "Compose an alert and follow its validation, review and publication workflow.",
  },
  {
    href: "/quickstart",
    name: "wxRegister and aviation",
    description:
      "Enter observations and save aviation drafts; distinguish preparation from transmission.",
  },
  {
    href: "/taf-checks",
    name: "Checking a TAF",
    description:
      "What the coding findings, the comparison with the latest report and the score mean.",
  },
  {
    href: "/contacts",
    name: "Staff and duty roster",
    description: "Find colleagues and check your roster and staff workflows.",
  },
  {
    href: "/attachments",
    name: "Documents and forms",
    description:
      "Find the available staff forms and operational reference documents.",
  },
];

export function Libraries() {
  return (
    <Section id="gms-tools" title="Tool guides">
      {libraries.map((library) => (
        <LinkCard action="Read guide" key={library.name} {...library} />
      ))}
    </Section>
  );
}

const phases = [
  {
    href: "/pre-season/general",
    name: "Pre-season actions",
    description:
      "Review the department actions to complete before the hurricane season starts.",
  },
  {
    href: "/warning-issued/met-department",
    name: "Warning issued actions",
    description:
      "Follow role-based procedures activated when a hurricane or storm warning is issued.",
  },
  {
    href: "/during-hurricane-storm",
    name: "During and after storm",
    description:
      "Access the actions that apply during active conditions and post-event recovery.",
  },
  {
    href: "/appendix/emergency-personnel",
    name: "Appendices",
    description:
      "Open reference lists for emergency personnel and MBIA vehicles.",
  },
];

export function Resources() {
  return (
    <Section id="operational-phases" title="Operational phases">
      {phases.map((phase) => (
        <LinkCard action="Open" key={phase.href} {...phase} />
      ))}
    </Section>
  );
}
