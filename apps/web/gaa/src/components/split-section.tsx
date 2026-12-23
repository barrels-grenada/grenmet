import type { ReactNode } from "react";
import { slugify } from "@/lib/headings";

/** A heading on the left and its content on the right; stacked on a phone. */
export function SplitSection({
  title,
  intro,
  children,
}: {
  readonly title: string;
  readonly intro?: string | undefined;
  readonly children: ReactNode;
}) {
  const id = slugify(title);
  return (
    <section
      aria-labelledby={id}
      className="mx-auto grid max-w-7xl gap-x-12 gap-y-6 px-4 py-12 lg:grid-cols-[1fr_2fr] lg:px-8 lg:py-16"
    >
      <div>
        <h2
          className="font-display text-gaa-navy text-2xl leading-snug font-bold sm:text-3xl"
          id={id}
        >
          {title}
        </h2>
        {intro ? (
          <p className="text-gaa-muted mt-3 max-w-prose leading-relaxed">
            {intro}
          </p>
        ) : null}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
