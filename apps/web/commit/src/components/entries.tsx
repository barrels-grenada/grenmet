import { cn } from "@barrelsgd/ui/lib/utils";
import type { ComponentType, ReactNode } from "react";
import type { AppSlug, Availability } from "@/lib/apps";
import { AVAILABILITY_LABELS, appLabel } from "@/lib/apps";
import { slugify } from "@/lib/heading-links";

// MDX components for structured release entries (server components only).
//
//   <New> <Entry app="bookings" status="live">Added x. #1234</Entry> </New>
//
// `postComponents(slug)` binds the post's file name so section ids match the
// `<file-name>-<heading>` ids of `###` headings.

const PILL =
  "text-2xs/5 inline-flex items-center rounded-full px-2 font-medium ring-1 ring-inset";

export function AppBadge({ app }: { app: AppSlug }) {
  return (
    <span
      className={cn(
        PILL,
        "bg-gray-950/5 text-gray-700 ring-gray-950/10 dark:bg-white/10 dark:text-gray-200 dark:ring-white/15"
      )}
    >
      {appLabel(app)}
    </span>
  );
}

export function BreakingBadge() {
  return (
    <span
      className={cn(
        PILL,
        "bg-gray-950 text-white ring-gray-950 dark:bg-white dark:text-gray-950 dark:ring-white"
      )}
    >
      Breaking
    </span>
  );
}

export function AvailabilityBadge({ status }: { status: Availability }) {
  return (
    <span
      className={cn(
        PILL,
        status === "live"
          ? "bg-sky-500/10 text-sky-700 ring-sky-500/20 dark:text-sky-300"
          : "bg-transparent text-gray-600 ring-gray-950/20 dark:text-gray-300 dark:ring-white/25"
      )}
    >
      {AVAILABILITY_LABELS[status]}
    </span>
  );
}

interface EntryProps {
  app?: AppSlug;
  children?: ReactNode;
  status?: Availability;
}

/** One past-tense line, ending in a pull request reference like `#1234`. */
export function Entry({ app, children, status }: EntryProps) {
  return (
    <li>
      {app || status ? (
        <span className="mr-2 inline-flex flex-wrap gap-1 align-middle">
          {app ? <AppBadge app={app} /> : null}
          {status ? <AvailabilityBadge status={status} /> : null}
        </span>
      ) : null}
      {children}
    </li>
  );
}

/** An entry in "Breaking changes and notices": it must say what to do. */
export function Notice({
  action,
  app,
  children,
  status,
}: EntryProps & { action: string }) {
  return (
    <Entry app={app} status={status}>
      {children} <strong>What you need to do:</strong> {action}
    </Entry>
  );
}

interface SectionProps {
  children?: ReactNode;
  /** The post's file name; set by `postComponents`. */
  prefix: string;
}

function Section({
  children,
  prefix,
  title,
}: SectionProps & { title: string }) {
  const id = `${prefix}-${slugify(title)}`;
  return (
    <section>
      <h3 id={id}>
        {title}
        <a
          aria-label={`Link to ${title}`}
          className="heading-link"
          href={`#${id}`}
        >
          #
        </a>
      </h3>
      <ul>{children}</ul>
    </section>
  );
}

export function New(props: SectionProps) {
  return <Section {...props} title="New" />;
}
export function Improved(props: SectionProps) {
  return <Section {...props} title="Improved" />;
}
export function Fixed(props: SectionProps) {
  return <Section {...props} title="Fixed" />;
}
export function Breaking(props: SectionProps) {
  return <Section {...props} title="Breaking changes and notices" />;
}

type WithoutPrefix = ComponentType<Omit<SectionProps, "prefix">>;

/** The component map for one post's MDX body. */
export function postComponents(slug: string) {
  const bind = (Component: ComponentType<SectionProps>): WithoutPrefix =>
    function Bound(props) {
      return <Component {...props} prefix={slug} />;
    };
  return {
    New: bind(New),
    Improved: bind(Improved),
    Fixed: bind(Fixed),
    Breaking: bind(Breaking),
    Entry,
    Notice,
  };
}
