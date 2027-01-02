import type { RequestKind } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";

export function ContactLink() {
  return (
    <Link
      className="text-gaa-ink font-medium underline underline-offset-4"
      href="/contact"
    >
      contact us
    </Link>
  );
}

/**
 * What to do without the form. Messages from the contact page can be read by staff who
 * may not see assistance requests, so a passenger who needs help is not sent there. The
 * travel tips ask for 48 hours.
 */
export function OtherWay({ kind }: { kind?: RequestKind }) {
  if (kind === "footage")
    return <>call the airport to ask how to make your request privately</>;
  return kind === "assistance" ? (
    <>
      tell your airline, travel agent or tour organizer which help you need, as
      early as you can, if possible at least 48 hours before departure
    </>
  ) : (
    <ContactLink />
  );
}

/** Shown while the browser asks which forms are open, and with scripts off. */
export function RequestsLoading({ kind }: { kind?: RequestKind }) {
  return (
    <>
      <p className="text-gaa-muted" role="status">
        Loading the form…
      </p>
      <noscript>
        <p className="mt-2">
          This form needs JavaScript. Without it, please{" "}
          <OtherWay kind={kind} />.
        </p>
      </noscript>
    </>
  );
}

export function RequestsFailed({
  kind,
  onRetry,
}: {
  kind?: RequestKind;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-4" role="alert">
      <p>
        We could not load the form. Try again, or <OtherWay kind={kind} />.
      </p>
      <Button className="h-11 px-5" onClick={onRetry} type="button">
        Try again
      </Button>
    </div>
  );
}
