import type { ReactNode } from "react";
import { SectionMark } from "@/components/section-mark";

interface PageHeaderProps {
  description?: string;
  /** Decorative mark before the title; it must be `aria-hidden`. */
  icon?: ReactNode;
  title: string;
}

/**
 * The top of a page: a large title on the navy band that starts with the trail
 * above it (pages layout). It carries no container of its own: the band reaches
 * the window's edges from inside the route group's container, so the title's
 * left edge lines up with the content beneath it at every breakpoint.
 */
export function PageHeader({ title, description, icon }: PageHeaderProps) {
  return (
    <header className="gm-band-end text-gm-text-inverse relative mb-5 pt-1 pb-5 sm:mb-8 sm:pb-7 lg:pb-9">
      <SectionMark />
      <h1 className="font-gm-heading text-heading-lg leading-heading-lg max-phone:text-heading-base max-phone:leading-heading-base sm:text-gm-display relative flex items-center gap-3 pr-16 font-bold tracking-wide text-balance wrap-anywhere uppercase sm:pr-24">
        {icon}
        {title}
      </h1>
      {description && (
        <p className="text-body-base leading-body-base relative mt-1.5 max-w-prose pr-16 text-pretty sm:mt-2 sm:pr-24">
          {description}
        </p>
      )}
    </header>
  );
}
