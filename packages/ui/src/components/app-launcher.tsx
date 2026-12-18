"use client";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@barrelsgd/ui/components/ui/popover";
import type { LauncherGroup } from "@barrelsgd/ui/lib/app-launcher";
import { LAUNCHER_APPS } from "@barrelsgd/ui/lib/app-launcher";
import { cn } from "@barrelsgd/ui/lib/utils";
import { LayoutGrid } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useRef } from "react";

const COLUMNS = 3;

const TRIGGER_CLASS =
  "text-foreground hover:bg-muted inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none";

/** Where an arrow key moves from tile `index`, or null when it is not one. */
function targetIndex(key: string, index: number, count: number) {
  switch (key) {
    case "ArrowRight":
      return Math.min(index + 1, count - 1);
    case "ArrowLeft":
      return Math.max(index - 1, 0);
    case "ArrowDown":
      return Math.min(index + COLUMNS, count - 1);
    case "ArrowUp":
      return Math.max(index - COLUMNS, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

interface AppLauncherProps {
  readonly className?: string;
  /** Built on the server with `buildLauncherGroups`. */
  readonly groups: readonly LauncherGroup[];
}

/**
 * The grid button every Barrels app shows in its header. It opens a panel
 * anchored to the button: a dialog with the apps in groups of three-per-row
 * tiles, every tile a link. Escape closes it and returns focus to the button;
 * arrow keys, Home and End move between tiles. The panel has a fixed size so
 * opening it shifts nothing. Presentational: the host builds `groups`.
 */
export function AppLauncher({ className, groups }: AppLauncherProps) {
  const panel = useRef<HTMLDivElement>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const tiles = Array.from(
      panel.current?.querySelectorAll<HTMLAnchorElement>(
        "a[data-launcher-tile]"
      ) ?? []
    );
    const current = tiles.indexOf(document.activeElement as HTMLAnchorElement);
    if (current === -1) {
      return;
    }
    const next = targetIndex(event.key, current, tiles.length);
    if (next === null) {
      return;
    }
    event.preventDefault();
    tiles[next]?.focus();
  }

  return (
    <Popover>
      <PopoverTrigger
        aria-label="Barrels apps"
        className={cn(TRIGGER_CLASS, className)}
        render={<button type="button" />}
      >
        <LayoutGrid aria-hidden="true" className="size-5" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="Barrels apps"
        className="h-[26rem] w-[20rem] max-w-[calc(100vw-1.5rem)] gap-0 overflow-y-auto p-3 motion-reduce:animate-none"
        onKeyDown={onKeyDown}
        sideOffset={8}
      >
        <div className="flex flex-col gap-4" ref={panel}>
          {groups.map((group) => (
            <section aria-labelledby={`launcher-${group.id}`} key={group.id}>
              <h2
                className="text-muted-foreground mb-2 px-1 text-xs font-semibold"
                id={`launcher-${group.id}`}
              >
                {group.label}
              </h2>
              <div className="grid grid-cols-3 gap-1">
                {group.tiles.map((tile) => {
                  const meta = LAUNCHER_APPS[tile.key];
                  const Icon = meta.icon;
                  return (
                    <a
                      className="hover:bg-muted focus-visible:ring-ring flex min-h-24 min-w-0 flex-col items-center gap-2 rounded-xl p-2 focus-visible:ring-2 focus-visible:outline-none"
                      data-launcher-tile=""
                      href={tile.href}
                      key={tile.key}
                    >
                      <span
                        className={cn(
                          "flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl",
                          meta.colour
                        )}
                      >
                        <Icon aria-hidden="true" className="size-6" />
                      </span>
                      <span className="text-foreground w-full truncate text-center text-xs font-medium">
                        {meta.label}
                      </span>
                    </a>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
