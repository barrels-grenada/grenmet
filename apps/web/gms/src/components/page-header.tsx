import type { ReactNode } from "react";

interface PageHeaderProps {
  description?: string;
  /** Decorative mark before the title; it must be `aria-hidden`. */
  icon?: ReactNode;
  title: string;
}

/**
 * Page title block. It sits under the breadcrumb trail (pages layout), so its
 * top padding is small. Deliberately carries no container of its own — it sits
 * inside the route group's container so the title's left edge lines up with
 * the content beneath it at every breakpoint.
 */
export function PageHeader({ title, description, icon }: PageHeaderProps) {
  return (
    <div className="mb-6 pt-3 lg:pt-4">
      <h1
        className={
          icon
            ? "font-gm-heading text-gm-display text-gm-heading flex items-center gap-3 font-bold tracking-wide text-balance uppercase"
            : "font-gm-heading text-gm-display text-gm-heading font-bold tracking-wide text-balance uppercase"
        }
      >
        {icon}
        {title}
      </h1>
      {description && (
        <p className="text-body-base text-gm-text-secondary leading-body-base mt-2 max-w-prose text-pretty">
          {description}
        </p>
      )}
    </div>
  );
}
