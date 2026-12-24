import type { StatTileProps } from "@barrelsgd/admin-kit/components/stat-tile";
import { StatTile } from "@barrelsgd/admin-kit/components/stat-tile";
import type { ReactNode } from "react";

/** The product frame can be narrower on a wide screen beside another panel. */
export function WeatherTiles({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="@container">
      <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @4xl:grid-cols-4">
        {children}
      </div>
    </div>
  );
}

export function WeatherTile(props: Omit<StatTileProps, "className">) {
  return (
    <StatTile {...props} className="min-w-0 overflow-visible wrap-anywhere" />
  );
}
