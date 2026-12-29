import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { AIRPORT_SITE_URL } from "@/lib/site";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <PageHeader
      lead="This address does not exist on the Authority’s website. Flights and passenger information are on the airport website."
      title="Page not found"
    >
      <div className="mt-8 flex flex-wrap gap-3">
        <Button
          asChild
          className="bg-gaa-gold text-gaa-navy-ink rounded-full hover:bg-white"
          size="touch"
        >
          <Link href="/">Go to the home page</Link>
        </Button>
        <Button
          asChild
          className="text-gaa-navy-ink hover:bg-gaa-gold rounded-full bg-white"
          size="touch"
        >
          <a href={AIRPORT_SITE_URL}>Go to the airport website</a>
        </Button>
      </div>
    </PageHeader>
  );
}
