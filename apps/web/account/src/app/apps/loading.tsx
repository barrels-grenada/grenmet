import { Skeleton } from "@barrelsgd/ui/components/ui/skeleton";
import { cn } from "@barrelsgd/ui/lib/utils";
import { AccountPageSkeleton } from "@/components/account-page-skeleton";
import type { ShelfKind } from "@/components/app-gallery/app-tile";
import {
  APPS_DESCRIPTION,
  SHELF_GRID,
  STORE_LINK,
  TILE_HEIGHTS,
} from "@/components/app-gallery/app-tile";
import { textLinkClass } from "@/components/form-styles";
import { storeHref } from "@/lib/app-gallery";

const YOUR_APPS = ["first", "second", "third", "fourth"] as const;
const MORE_APPS = ["first", "second", "third", "fourth", "fifth", "sixth"];

/** A shelf of placeholder tiles: the grid, tile height and logo size of the page. */
function ShelfSkeleton({
  keys,
  shelf,
  title,
}: {
  readonly keys: readonly string[];
  readonly shelf: ShelfKind;
  readonly title: string;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <h2 className="text-foreground text-lg font-semibold">{title}</h2>
      <ul className={SHELF_GRID}>
        {keys.map((key) => (
          <li
            className={cn(
              TILE_HEIGHTS[shelf],
              "flex flex-col items-center gap-1 px-1 pt-1"
            )}
            key={key}
          >
            <Skeleton className="size-12 rounded-2xl" />
            <Skeleton className="h-4 w-12" />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Same frame as `page.tsx`: both shelves, with tiles of the real size. */
export default function Loading() {
  return (
    <AccountPageSkeleton
      current="apps"
      description={APPS_DESCRIPTION}
      label="your apps"
      title="Apps"
    >
      <div className="flex flex-col gap-5">
        <ShelfSkeleton keys={YOUR_APPS} shelf="yours" title="Your apps" />
        <ShelfSkeleton keys={MORE_APPS} shelf="more" title="More apps" />
        <a className={textLinkClass} href={storeHref()}>
          {STORE_LINK.label}
        </a>
      </div>
    </AccountPageSkeleton>
  );
}
