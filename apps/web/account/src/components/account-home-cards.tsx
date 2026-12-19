import { IconTile } from "@barrelsgd/ui/components/ui/icon-tile";
import { ChevronRight } from "@barrelsgd/ui/lib/icons";
import type { Route } from "next";
import Link from "next/link";
import type { AccountGroup, AccountRow } from "@/lib/account-sections";
import { DELETE_ACCOUNT_ROW } from "@/lib/account-sections";

const ROW_CLASS = "flex min-h-16 items-center gap-3 px-4 py-3 text-left";

function RowBody({ row }: { readonly row: AccountRow }) {
  return (
    <>
      <IconTile icon={row.icon} tone={row.tone} />
      <span className="min-w-0 flex-1">
        <span className="text-foreground block truncate text-sm font-medium">
          {row.title}
        </span>
        <span className="text-muted-foreground block truncate text-sm">
          {row.summary}
        </span>
      </span>
    </>
  );
}

/** A row that opens a page, or, with no `href`, a "Coming soon" row. */
function Row({ row }: { readonly row: AccountRow }) {
  if (row.href) {
    return (
      <Link
        className={`${ROW_CLASS} hover:bg-muted focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset`}
        href={row.href as Route}
      >
        <RowBody row={row} />
        <ChevronRight
          aria-hidden="true"
          className="text-muted-foreground size-5 shrink-0"
        />
      </Link>
    );
  }
  return (
    <div className={`${ROW_CLASS} opacity-80`}>
      <RowBody row={row} />
      <span className="bg-muted text-muted-foreground shrink-0 rounded-full px-2.5 py-1 text-xs font-medium">
        Coming soon
      </span>
    </div>
  );
}

/**
 * Small group labels over rounded card groups: each row an icon tile, a title
 * and a one-line summary. "Delete my account" is a card of its own, apart from
 * the everyday rows. Rows for pages that do not exist yet say "Coming soon".
 */
export function AccountCards({
  groups,
}: {
  readonly groups: readonly AccountGroup[];
}) {
  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <section aria-label={group.label} key={group.label}>
          <h2 className="text-muted-foreground mb-2 px-4 text-sm font-medium">
            {group.label}
          </h2>
          <div className="border-border bg-card divide-border divide-y overflow-hidden rounded-3xl border">
            {group.rows.map((row) => (
              <Row key={row.title} row={row} />
            ))}
          </div>
          {group.label === "Data & privacy" ? (
            <div className="border-border bg-card mt-3 overflow-hidden rounded-3xl border">
              <Row row={DELETE_ACCOUNT_ROW} />
            </div>
          ) : null}
        </section>
      ))}
    </div>
  );
}
