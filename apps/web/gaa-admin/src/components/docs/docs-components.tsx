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
      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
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

const documents = [
  {
    href: "/hurricane-plan",
    name: "Tropical Cyclone Emergency Plan",
    category: "Preparedness and response",
    description:
      "Department responsibilities, preparations and actions before, during and after a tropical cyclone.",
  },
  {
    href: "/quickstart",
    name: "GMS Staff Guide",
    category: "Working with our tools",
    description:
      "Practical guidance for weather products, observations, alerts and staff administration.",
  },
];

export function Guides({ catalogue = false }: { catalogue?: boolean }) {
  if (catalogue) {
    return (
      <div className="not-prose my-8 grid gap-4 sm:grid-cols-2">
        {documents.map((document) => (
          <Card key={document.href}>
            <CardHeader>
              <p className="text-muted-foreground text-xs">
                {document.category}
              </p>
              <CardTitle className="text-base">{document.name}</CardTitle>
              <CardDescription>{document.description}</CardDescription>
            </CardHeader>
            <CardContent className="mt-auto">
              <DocsButton arrow="right" href={document.href} variant="link">
                Read document
                <span className="sr-only">: {document.name}</span>
              </DocsButton>
            </CardContent>
          </Card>
        ))}
      </div>
    );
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
