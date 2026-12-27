import Image from "next/image";
import Link from "next/link";
import { NavLink } from "@/components/nav-link";
import { SiteMenu } from "@/components/site-menu";
import { MAIN_LINKS } from "@/lib/nav";

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 bg-white">
      <div className="mx-auto flex h-16 max-w-[80rem] items-center gap-7 px-5 lg:h-[4.5rem]">
        <Link className="flex min-h-12 shrink-0 items-center" href="/">
          <Image
            alt="Grenada Airports Authority, first page"
            className="h-[2.375rem] w-auto lg:h-11"
            height={40}
            preload
            src="/images/gaa-logo-blue.png"
            width={78}
          />
        </Link>
        <nav aria-label="Main" className="ml-auto hidden lg:block">
          <ul className="flex gap-6">
            {MAIN_LINKS.map((link) => (
              <li key={link.href}>
                <NavLink
                  className="inline-flex min-h-12 items-center font-bold decoration-[3px] underline-offset-[6px] hover:underline"
                  data-analytics-event="navigation_category_selected"
                  href={link.href}
                >
                  {link.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto lg:ml-0">
          <SiteMenu />
        </div>
      </div>
    </header>
  );
}
