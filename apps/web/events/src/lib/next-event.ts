import type { InviteListResult } from "@/data/volunteer-actions";
import type { ManagedEvent, SettlementSummary } from "@/domain/types";
import { grenadaDateKey } from "@/lib/datetime";

/**
 * Mapping for the overview's "next event" panel and its to-do list. Pure: the
 * page reads the listings, the settlement summaries and the volunteer links,
 * and this turns them into what the panel says. Nothing here is a made-up
 * figure; a number with no source is left out, not guessed.
 */

/**
 * The event the overview leads with: the soonest one that has not ended and is
 * not cancelled. A published event wins over a draft, so a draft for next year
 * never hides this week's fete.
 */
export function nextEventOf(
  listings: readonly ManagedEvent[],
  now: Date
): ManagedEvent | null {
  const upcoming = listings
    .filter(
      (event) =>
        event.status !== "cancelled" && Date.parse(event.endsAt) > now.getTime()
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return (
    upcoming.find((event) => event.status === "published") ??
    upcoming[0] ??
    null
  );
}

function dayNumber(key: string): number {
  const [year, month, day] = key.split("-").map(Number);
  return Math.round(
    Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1) / 86_400_000
  );
}

/** "Happening now", "Today", "Tomorrow" or "In 8 days", by the Grenada calendar. */
export function countdownLabel(
  event: Pick<ManagedEvent, "endsAt" | "startsAt">,
  now: Date
): string {
  if (Date.parse(event.startsAt) <= now.getTime()) {
    return "Happening now";
  }
  const days =
    dayNumber(grenadaDateKey(event.startsAt)) - dayNumber(grenadaDateKey(now));
  if (days <= 0) {
    return "Today";
  }
  if (days === 1) {
    return "Tomorrow";
  }
  return `In ${days} days`;
}

/** Tickets sold against capacity, from the event's settlement row. Null when it has none. */
export function ticketsSold(
  event: Pick<ManagedEvent, "admission" | "capacity">,
  row: SettlementSummary | undefined
): { capacity: number; sold: number } | null {
  if (event.admission !== "ticketed" || !row) {
    return null;
  }
  return { sold: row.claimed, capacity: event.capacity };
}

export interface DoorTeam {
  /** Volunteer links made and not taken back. */
  readonly links: number;
  /** Links a phone has opened: each is one paired gate phone. */
  readonly paired: number;
}

/** The door team from the event's volunteer links (revoked and expired-unopened ones left out); null when the list is not available. */
export function doorTeamOf(
  result: InviteListResult | null,
  now: Date
): DoorTeam | null {
  if (!result?.ok) {
    return null;
  }
  // A link not opened by its deadline can no longer be opened: it is neither
  // pending nor paired, so it never keeps "not opened yet" Needed for ever.
  const live = result.invites.filter(
    (invite) =>
      !invite.revoked &&
      (invite.bound || Date.parse(invite.openBy) > now.getTime())
  );
  return {
    links: live.length,
    paired: live.filter((invite) => invite.bound).length,
  };
}

export interface TodoItem {
  readonly detail: string;
  readonly href: string;
  readonly id: string;
  /** Where the organiser goes to act, when the row needs something done. */
  readonly linkLabel: string;
  readonly status: "needed" | "ready";
  readonly title: string;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * What is left before the night, from real state only: whether the event is
 * published, has ticket tiers, has a door team and phones, and has open
 * settlement issues. The door rows need the volunteer links, so they are left
 * out when those are not readable (`door` null).
 */
export function todoBefore(
  event: ManagedEvent,
  row: SettlementSummary | undefined,
  door: DoorTeam | null
): TodoItem[] {
  const editor = `/dash/events/${encodeURIComponent(event.id)}`;
  const items: TodoItem[] = [];

  items.push(
    event.status === "published"
      ? {
          id: "publish",
          title: "Event page",
          detail: "Published, so people can find it.",
          status: "ready",
          href: editor,
          linkLabel: "Edit",
        }
      : {
          id: "publish",
          title: "Publish the event",
          detail: "It is still a draft, so nobody can see it.",
          status: "needed",
          href: editor,
          linkLabel: "Open editor",
        }
  );

  if (event.admission !== "ticketed") {
    return items;
  }

  if (event.tiers.length === 0) {
    items.push({
      id: "tiers",
      title: "Ticket tiers",
      detail: "No tier yet, so nothing is on sale.",
      status: "needed",
      href: `${editor}#admission`,
      linkLabel: "Add a tier",
    });
  } else {
    const left = event.tiers.reduce((sum, tier) => sum + tier.remaining, 0);
    items.push({
      id: "tiers",
      title: "Ticket tiers",
      detail: `${plural(event.tiers.length, "tier")}, ${plural(left, "ticket")} left.`,
      status: "ready",
      href: `${editor}#admission`,
      linkLabel: "Edit",
    });
  }

  if (door) {
    const unopened = door.links - door.paired;
    if (door.links === 0) {
      items.push({
        id: "door-team",
        title: "Door team",
        detail: "No volunteer link made yet.",
        status: "needed",
        href: `${editor}/door`,
        linkLabel: "Invite volunteers",
      });
    } else if (unopened > 0) {
      items.push({
        id: "door-team",
        title: "Door team invitations",
        detail: `${plural(unopened, "link")} not opened yet.`,
        status: "needed",
        href: `${editor}/door`,
        linkLabel: "Open door",
      });
    } else {
      items.push({
        id: "door-team",
        title: "Door team invitations",
        detail: `All ${plural(door.links, "link")} opened.`,
        status: "ready",
        href: `${editor}/door`,
        linkLabel: "Open door",
      });
    }
    items.push(
      door.paired === 0
        ? {
            id: "gate-phones",
            title: "Pair a gate phone",
            detail: "No phone is paired to scan tickets yet.",
            status: "needed",
            href: `${editor}/door`,
            linkLabel: "Open door",
          }
        : {
            id: "gate-phones",
            title: "Gate phones",
            detail: `${plural(door.paired, "phone")} paired.`,
            status: "ready",
            href: `${editor}/door`,
            linkLabel: "Open door",
          }
    );
  }

  if (row && row.issues > 0) {
    items.push({
      id: "settlement",
      title: "Settlement issues",
      detail: `${plural(row.issues, "issue")} to look at.`,
      status: "needed",
      href: `${editor}/settlement`,
      linkLabel: "Open finance",
    });
  } else if (row) {
    items.push({
      id: "settlement",
      title: "Settlement",
      detail: "No open issues.",
      status: "ready",
      href: `${editor}/settlement`,
      linkLabel: "Open finance",
    });
  }

  return items;
}
