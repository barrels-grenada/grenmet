import type { ReactNode } from "react";
import { slugify } from "@/lib/headings";

/** A heading on the left and its content on the right; stacked on a phone. */
export function SplitSection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  const id = slugify(title);
  return (
    <section
      aria-labelledby={id}
      className="mx-auto grid max-w-[85rem] gap-x-8 gap-y-6 px-5 py-12 md:grid-cols-[1fr_1.4fr] md:py-20"
    >
      <div>
        <h2
          className="font-display text-head text-gaa-navy font-extrabold"
          id={id}
        >
          {title}
        </h2>
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}
