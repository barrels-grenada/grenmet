import type { Route } from "next";
import Link from "next/link";
import type { ChannelChip, ChannelTone } from "@/lib/desk/board";

const DOT: Record<ChannelTone, string> = {
  bad: "bg-destructive",
  neutral: "bg-muted-foreground",
  ok: "bg-success",
};

/**
 * The state of each outbound channel, above the board. The words carry the
 * meaning; the dot is extra. `chips: null` means the status could not be read,
 * which must never look like "no channels".
 */
export function ChannelHealth({
  chips,
}: {
  chips: readonly ChannelChip[] | null;
}) {
  if (chips === null) {
    return (
      <p className="text-body-sm text-muted-foreground" role="status">
        Channel status could not be loaded. This is not an all-clear.
      </p>
    );
  }
  if (chips.length === 0) {
    return (
      <p className="text-body-sm text-muted-foreground">
        No webhook is set up and no delivery job has run yet.
      </p>
    );
  }
  return (
    <ul
      aria-label="Outbound channels"
      className="text-caption flex flex-wrap gap-2"
    >
      {chips.map((chip) => (
        <li
          className="bg-muted inline-flex items-center gap-2 rounded-full px-3 py-1 font-medium"
          key={chip.label}
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${DOT[chip.tone]}`}
          />
          {chip.href ? (
            <Link
              className="inline-flex min-h-11 items-center underline"
              href={chip.href as Route}
            >
              {chip.label}
            </Link>
          ) : (
            chip.label
          )}
        </li>
      ))}
    </ul>
  );
}
