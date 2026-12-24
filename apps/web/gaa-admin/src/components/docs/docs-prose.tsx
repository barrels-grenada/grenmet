import { cn } from "@barrelsgd/ui/lib/utils";
import type { ReactNode } from "react";

/**
 * Reading styles for documentation pages. Child selectors on semantic tokens
 * stand in for the typography plugin the old docs host used.
 */
export function DocsProse({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <article
      className={cn(
        "text-foreground relative max-w-[68ch] text-base/7 break-words",
        "[&_h1]:mb-4 [&_h1]:text-3xl/9 [&_h1]:font-semibold",
        "[&_h2]:mt-10 [&_h2]:mb-3 [&_h2]:scroll-mt-20 [&_h2]:text-xl [&_h2]:font-semibold",
        "[&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:font-semibold",
        "[&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6",
        "[&_a]:text-primary [&_a]:underline [&_a]:underline-offset-4",
        "[&_.lead]:text-muted-foreground [&_.lead]:text-base/7",
        "[&_code]:bg-muted [&_code]:rounded [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.85em] [&_strong]:font-semibold",
        "[&_blockquote]:border-l-2 [&_blockquote]:pl-4 [&_hr]:my-8 [&_table]:my-4 [&_table]:w-full [&_table]:text-left [&_td]:border-b [&_td]:py-2 [&_td]:pr-4 [&_th]:border-b [&_th]:py-2 [&_th]:font-medium",
        className
      )}
    >
      {children}
    </article>
  );
}
