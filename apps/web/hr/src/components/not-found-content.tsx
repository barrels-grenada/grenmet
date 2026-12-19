import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";

/** The "Page not found" body, with no landmark: the frame around it owns `main`. */
export function NotFoundContent() {
  return (
    <div className="space-y-3">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-muted-foreground">
        There is no page at this address. Check the link you followed.
      </p>
      <Link className={buttonVariants()} href="/">
        Back to your organisations
      </Link>
    </div>
  );
}
