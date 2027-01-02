import { MDXContent } from "@content-collections/mdx/react";
import type { ComponentProps } from "react";
import { slugify } from "@/lib/headings";

export const components = {
  // Plain-text headings get the same id that `sectionHeadings` links to.
  h2: ({ children, ...props }: ComponentProps<"h2">) => (
    <h2
      id={typeof children === "string" ? slugify(children) : undefined}
      {...props}
    >
      {children}
    </h2>
  ),
};

/** Text from `content/`, in the site's reading style. */
export function Prose({ children }: Readonly<ComponentProps<"div">>) {
  return (
    <div className="prose prose-headings:font-display prose-headings:font-extrabold prose-headings:tracking-[-0.03em] prose-a:underline-offset-4 max-w-[70ch] break-words">
      {children}
    </div>
  );
}

export function MdxContent({ code }: { readonly code: string }) {
  return (
    <Prose>
      <MDXContent code={code} components={components} />
    </Prose>
  );
}
