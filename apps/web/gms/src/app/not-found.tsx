import { buttonVariants } from "@barrelsgd/ui/components/ui/button";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { SiteSearchForm } from "@/components/site-search-form";

// Renders inside the root layout, so the site navigation stays usable.
export default function NotFound() {
  return (
    <div className="ui-column pb-10">
      <PageHeader
        description="This page does not exist or has moved. Current forecasts and warnings are always on the home page."
        title="Page not found"
      />
      <div className="max-w-xl space-y-5">
        <SiteSearchForm id="not-found-search" />
        <Link className={buttonVariants()} href="/">
          Go to the forecast
        </Link>
      </div>
    </div>
  );
}
