import { cn } from "@barrelsgd/ui/lib/utils";
import Image from "next/image";
import Link from "next/link";
import { NavLinks } from "@/components/nav-links";
import { SiteMenu } from "@/components/site-menu";
import { ThemeToggle } from "@/components/theme-toggle";
import { siteSections } from "@/lib/sections";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, SITE_NAME } from "@/lib/site";

const SHORT_ROW = 6;

export function SiteHeader() {
  // Handed to the browser as data: the settings exist only at build time.
  const items = siteSections(shown);
  // The row fits a sideways tablet until News, Careers and Tenders are all on.
  const short = items.length <= SHORT_ROW;
  return (
    <header className="on-dark bg-gaa-navy-ink text-white">
      <div className="mx-auto flex h-[4.375rem] max-w-[85rem] items-center gap-3 px-5 xl:h-[5.25rem]">
        <Link className="mr-auto flex min-h-12 items-center" href="/">
          <Image
            alt={`${SITE_NAME}, home`}
            className="h-[2.625rem] w-auto xl:h-12"
            height={192}
            preload
            src="/images/gaa-logo-white.png"
            width={373}
          />
        </Link>
        <nav
          aria-label="Main"
          className={cn("hidden", short ? "lg:block" : "xl:block")}
        >
          <NavLinks items={items} layout="row" />
        </nav>
        <ThemeToggle />
        <a
          className="text-gaa-navy-ink hover:bg-gaa-gold hidden min-h-12 items-center rounded-full bg-white px-5 font-bold sm:inline-flex"
          href={AIRPORT_SITE_URL}
        >
          I’m travelling
        </a>
        <SiteMenu className={short ? "lg:hidden" : "xl:hidden"} items={items} />
      </div>
    </header>
  );
}
