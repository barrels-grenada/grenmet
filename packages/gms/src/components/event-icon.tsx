/**
 * OCHA Humanitarian Icons for CAP event terms (#1308). The API serves each icon as
 * data (`GET /api/cap/event-icons`, empty while the `cap-oasis-event-terms` flag is
 * off); this draws it as elements, never as markup. Icons are decoration next to the
 * event text, so they are `aria-hidden`. A page that draws one also renders
 * `EventIconsCredit` (CC BY 3.0 IGO needs the credit).
 */

const LICENCE_URL = "https://creativecommons.org/licenses/by/3.0/igo/";

export interface EventIconShape {
  attributes: Record<string, string>;
  tag: "circle" | "path" | "rect";
}

export interface EventIconData {
  shapes: EventIconShape[];
  view_box: string;
}

export interface EventIconItem {
  event: string;
  icon?: EventIconData | null;
}

export interface EventIconCatalogue {
  credit: string;
  credit_url: string;
  enabled: boolean;
  fallback?: EventIconItem | null;
  items: EventIconItem[];
}

/** The icon for an event name, or null when the flag is off or the term has none. */
export function eventIconFor(
  catalogue: EventIconCatalogue | null | undefined,
  event: string
): EventIconData | null {
  if (!catalogue?.enabled) {
    return null;
  }
  const wanted = event.trim().toLowerCase();
  const item = catalogue.items.find((entry) => entry.event === wanted);
  if (item) {
    return item.icon ?? null;
  }
  return catalogue.fallback?.icon ?? null;
}

export function EventIcon({
  className,
  icon,
}: {
  className?: string;
  icon: EventIconData | null;
}) {
  if (!icon) {
    return null;
  }
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="currentColor"
      focusable="false"
      viewBox={icon.view_box}
      xmlns="http://www.w3.org/2000/svg"
    >
      {icon.shapes.map((shape, index) => {
        const key = `${shape.tag}-${index}`;
        if (shape.tag === "circle") {
          return (
            <circle
              cx={shape.attributes.cx}
              cy={shape.attributes.cy}
              key={key}
              r={shape.attributes.r}
            />
          );
        }
        if (shape.tag === "rect") {
          return (
            <rect
              height={shape.attributes.height}
              key={key}
              rx={shape.attributes.rx}
              ry={shape.attributes.ry}
              width={shape.attributes.width}
              x={shape.attributes.x}
              y={shape.attributes.y}
            />
          );
        }
        return <path d={shape.attributes.d} key={key} />;
      })}
    </svg>
  );
}

/** The credit line for the foot of any page that shows an event icon. */
export function EventIconsCredit({
  catalogue,
  className,
}: {
  catalogue: EventIconCatalogue | null | undefined;
  className?: string;
}) {
  if (!catalogue?.enabled) {
    return null;
  }
  return (
    <p className={className}>
      Event icons adapted from the OCHA Humanitarian Icons, licensed{" "}
      <a
        className="underline"
        href={LICENCE_URL}
        rel="noreferrer"
        target="_blank"
      >
        CC BY 3.0 IGO
      </a>
      .{" "}
      <a
        className="underline"
        href={catalogue.credit_url}
        rel="noreferrer"
        target="_blank"
      >
        {catalogue.credit}
      </a>
    </p>
  );
}
