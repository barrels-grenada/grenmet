import { Table, TableCell } from "@barrelsgd/ui/components/ui/table";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { ReactNode } from "react";

/** Keep the headers and a single set of controls when the sidebar leaves
 * less than 56rem for a table. Each record then reads down the page. */
export function RecordTable({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <Table
      className={cn(
        "wrap-anywhere @max-4xl:block @max-4xl:[&_tbody]:block @max-4xl:[&_tbody_tr]:grid [&_td]:whitespace-normal @max-4xl:[&_thead]:sr-only",
        className
      )}
    >
      {children}
    </Table>
  );
}

export function DetailCell({
  children,
  className,
  label,
}: {
  children: ReactNode;
  className?: string;
  label: string;
}) {
  return (
    <TableCell className="@max-4xl:grid @max-4xl:grid-cols-[7rem_minmax(0,1fr)] @max-4xl:items-baseline @max-4xl:gap-2 @max-4xl:py-1">
      <span
        aria-hidden="true"
        className="text-muted-foreground text-xs @4xl:hidden"
      >
        {label}
      </span>
      <div className={className}>{children}</div>
    </TableCell>
  );
}
