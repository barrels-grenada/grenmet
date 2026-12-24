import { Button } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";

export function ContactLink() {
  return (
    <Link
      className="text-gaa-navy font-medium underline underline-offset-4"
      href="/contact"
    >
      contact us
    </Link>
  );
}

/** Shown while the browser asks which forms are open, and with scripts off. */
export function RequestsLoading() {
  return (
    <>
      <p className="text-gaa-muted" role="status">
        Loading the form…
      </p>
      <noscript>
        <p className="mt-2">
          This form needs JavaScript. You can also phone or email us: see the
          contact page.
        </p>
      </noscript>
    </>
  );
}

export function RequestsFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="space-y-4" role="alert">
      <p>
        We could not load the form. Try again, or <ContactLink />.
      </p>
      <Button className="h-11 px-5" onClick={onRetry} type="button">
        Try again
      </Button>
    </div>
  );
}
