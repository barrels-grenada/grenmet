import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";
import { SiteSearchForm } from "@/components/site-search-form";

// Renders inside the root layout, so the site navigation stays usable.
export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl space-y-5 px-4 py-10">
      <div className="space-y-3">
        <h1 className="font-gm-heading text-gm-display text-gm-heading font-bold tracking-wide uppercase">
          Page not found
        </h1>
        <p className="text-body-base text-gm-text-secondary leading-body-base">
          This page does not exist or has moved. Current forecasts and warnings
          are always on the home page.
        </p>
      </div>
      <SiteSearchForm id="not-found-search" />
      <Link className={buttonVariants()} href="/">
        Go to the forecast
      </Link>
    </div>
  );
}
