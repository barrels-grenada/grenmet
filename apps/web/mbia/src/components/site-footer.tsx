import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { NavLink } from "@/components/nav-link";
import { FOOTER_LINKS } from "@/lib/nav";

const LINK =
  "inline-flex min-h-[2.875rem] min-w-11 items-center font-bold underline underline-offset-[5px] hover:text-gaa-yellow";

export function SiteFooter() {
  return (
    <div className="pt-16 md:pt-20">
      <div aria-hidden="true" className="terminal-roof" />
      <footer className="on-dark bg-gaa-deep -mt-px text-white">
        <div className="mx-auto max-w-[80rem] px-5 pt-11 pb-10">
          <div className="grid items-end gap-6 md:grid-cols-[1fr_auto]">
            <h2 className="text-sign font-extrabold">Ask a person</h2>
            <a
              className="hover:text-gaa-yellow inline-flex min-h-11 items-center text-[clamp(2.0625rem,6.6vw,5.5rem)] leading-none font-black tracking-[-0.045em] whitespace-nowrap"
              href="tel:+14734444555"
            >
              +1 473 444 4555
            </a>
          </div>
          <nav aria-label="Footer">
            <ul className="mt-10 grid grid-cols-2 gap-x-7 border-t-[3px] border-white/20 pt-5 sm:flex sm:flex-wrap">
              {FOOTER_LINKS.map((link) => (
                <li key={link.href}>
                  <NavLink className={LINK} href={link.href}>
                    {link.label}
                  </NavLink>
                </li>
              ))}
              <li>
                <PrivacyChoicesButton className={`${LINK} cursor-pointer`} />
              </li>
              <li>
                <a className={LINK} href="mailto:gaa@gaa.gd">
                  gaa@gaa.gd
                </a>
              </li>
            </ul>
          </nav>
          <p className="mt-5 text-[15px] text-white/80">
            Maurice Bishop International Airport, Point Salines, St.
            George&rsquo;s, Grenada. Run by the Grenada Airports Authority. ©{" "}
            {new Date().getFullYear()}
          </p>
        </div>
      </footer>
    </div>
  );
}
