import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import {
  MAIN_CONTENT_ID,
  SkipLink,
} from "@barrelsgd/ui/components/ui/skip-link";
import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <SkipLink />
      <main
        className="mx-auto max-w-xl space-y-3 p-6 outline-none"
        id={MAIN_CONTENT_ID}
        tabIndex={-1}
      >
        <h1 className="text-2xl font-semibold">Page not found</h1>
        <p className="text-muted-foreground">
          This page does not exist or has moved.
        </p>
        <Link className={buttonVariants({ className: "min-h-11" })} href="/">
          Back to the home page
        </Link>
      </main>
    </>
  );
}
