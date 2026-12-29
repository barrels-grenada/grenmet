import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import {
  Accessibility,
  Baby,
  BookUser,
  Luggage,
  PawPrint,
  Search,
  ShoppingBag,
  Wifi,
} from "lucide-react";
import { NavLink } from "@/components/nav-link";
import type { ServiceIcon } from "@/lib/first-page";
import { GOOD_TO_KNOW } from "@/lib/first-page";

const ICONS: Record<ServiceIcon, LucideIcon> = {
  assistance: Accessibility,
  baggage: Luggage,
  customs: ShoppingBag,
  family: Baby,
  lost: Search,
  passport: BookUser,
  pets: PawPrint,
  wifi: Wifi,
};

const FIELD: Partial<Record<ServiceIcon, string>> = {
  assistance: "bg-gaa-green text-white",
  customs: "bg-gaa-yellow",
};

/** Eight short answers, each opening its page. */
export function GoodToKnow() {
  return (
    <section
      aria-labelledby="good-to-know"
      className="bg-gaa-mist px-5 py-6 md:py-11"
    >
      <div className="mx-auto max-w-[77.5rem]">
        <h2 className="text-part font-extrabold" id="good-to-know">
          Good to know
        </h2>
        <ul className="mt-3.5 grid grid-cols-2 gap-2.5 md:mt-6 md:grid-cols-4 md:gap-4">
          {GOOD_TO_KNOW.map(({ href, icon, text, title }) => {
            const Icon = ICONS[icon];
            return (
              <li key={title}>
                <NavLink
                  className={cn(
                    "group flex h-full flex-col rounded-3xl p-4 transition-[scale] active:scale-[0.97] motion-reduce:transition-none md:p-5.5",
                    FIELD[icon] ?? "bg-white"
                  )}
                  href={href}
                >
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      "size-7 md:size-9",
                      !FIELD[icon] && "text-gaa-green"
                    )}
                  />
                  <span className="mt-2 text-[17px] leading-tight font-extrabold underline-offset-4 group-hover:underline lg:text-xl">
                    {title}
                  </span>{" "}
                  <span
                    className={cn(
                      "mt-1 text-[15px] leading-snug",
                      !FIELD[icon] && "text-gaa-muted"
                    )}
                  >
                    {text}
                  </span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
