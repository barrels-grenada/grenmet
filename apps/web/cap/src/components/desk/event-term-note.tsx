import type {
  CapEventIconItem,
  CapEventIconsPublic,
} from "@barrelsgd/api-client";
import {
  EventIcon,
  EventIconsCredit,
} from "@barrelsgd/gms/components/event-icon";

/**
 * The OASIS event term the warning will carry in its CAP message (#1308), with its
 * icon. Shown only while the `cap-oasis-event-terms` flag is on. The term follows
 * the event: an event outside the GMS list is sent as "other event", never blank.
 */
export function EventTermNote({
  eventTerms,
  term,
}: {
  eventTerms?: CapEventIconsPublic | null;
  term: CapEventIconItem | null;
}) {
  if (!eventTerms) {
    return null;
  }
  return (
    <div className="text-body-sm space-y-1">
      {term ? (
        <p className="flex items-center gap-2">
          {term.icon ? <EventIcon className="size-6" icon={term.icon} /> : null}
          <span>
            OASIS event term: <strong>{term.term}</strong> ({term.code})
          </span>
        </p>
      ) : (
        <p role="status">
          Choose or type an event: every warning needs a standard OASIS event
          term.
        </p>
      )}
      <EventIconsCredit
        catalogue={eventTerms}
        className="text-muted-foreground"
      />
    </div>
  );
}
