import { Button } from "@barrelsgd/ui/components/ui/button";
import Image from "next/image";
import Link from "next/link";
import { MobileMenu } from "@/components/mobile-menu";
import { NavLinks } from "@/components/nav-links";
import { ThemeToggle } from "@/components/theme-toggle";
import { siteSections } from "@/lib/sections";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, SITE_NAME } from "@/lib/site";

export function SiteHeader() {
  // Handed to the browser as data: the settings exist only at build time.
  const items = siteSections(shown);
  return (
    <header className="border-gaa-rule border-b">
      <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-3 lg:px-8">
        <Link
          className="focus-visible:ring-ring mr-auto rounded-md outline-none focus-visible:ring-2"
          href="/"
        >
          <Image
            alt={`${SITE_NAME}, home`}
            className="h-12 w-auto dark:hidden"
            height={192}
            preload
            src="/images/gaa-logo-blue.png"
            width={373}
          />
          <Image
            alt={`${SITE_NAME}, home`}
            className="hidden h-12 w-auto dark:block"
            height={192}
            src="/images/gaa-logo-white.png"
            width={373}
          />
        </Link>
        <nav aria-label="Main" className="hidden xl:block">
          <NavLinks items={items} layout="row" />
        </nav>
        <Button
          asChild
          className="border-gaa-muted ml-2 hidden min-h-11 px-4 xl:inline-flex"
          variant="outline"
        >
          <a href={AIRPORT_SITE_URL}>Airport website</a>
        </Button>
        <ThemeToggle />
        <MobileMenu items={items} />
      </div>
    </header>
  );
}
