import { cn } from "@barrelsgd/ui/lib/utils";
import type { LucideIcon } from "lucide-react";
import { Fuel, Package, Presentation, Send } from "lucide-react";
import Image from "next/image";
import type { BusinessIcon, BusinessOffer } from "@/lib/home";
import { BUSINESS } from "@/lib/home";

const ICONS: Record<BusinessIcon, LucideIcon> = {
  cargo: Package,
  meeting: Presentation,
  private: Send,
  supply: Fuel,
};

function Tile({ offer }: { readonly offer: BusinessOffer }) {
  const Icon = offer.icon ? ICONS[offer.icon] : undefined;
  return (
    <a
      className={cn(
        "group relative flex h-full min-h-37 flex-col overflow-hidden rounded-[1.75rem] transition-[scale] duration-300 active:scale-[0.97] motion-reduce:transition-none md:rounded-[2.375rem]",
        offer.field
      )}
      href={offer.href}
    >
      {offer.photo ? (
        <Image
          alt={offer.photo.alt}
          className={cn(
            "w-full object-cover md:h-[clamp(13rem,21vw,18.75rem)]",
            offer.photo.wide ? "h-43" : "h-28"
          )}
          height={480}
          src={offer.photo.src}
          style={{ objectPosition: offer.photo.focus }}
          width={720}
        />
      ) : null}
      {Icon ? (
        <Icon
          aria-hidden="true"
          className="text-gaa-navy-ink mt-4 ml-3.5 size-11 rounded-full bg-white p-2.5 md:mt-5.5 md:ml-5 md:size-15 md:p-3.5"
        />
      ) : null}
      <span
        className={cn(
          "px-4 pt-3.5 pb-4 md:px-5.5 md:pb-5.5",
          Icon && "md:mt-auto"
        )}
      >
        <strong className="font-display block text-[1.1875rem] leading-[1.1] font-extrabold tracking-[-0.035em] text-balance underline-offset-4 group-hover:underline md:text-[clamp(1.25rem,2vw,1.625rem)]">
          {offer.title}
        </strong>{" "}
        <span className="mt-1.5 block text-[15px] leading-snug md:text-base">
          {offer.text}
        </span>
      </span>
      {offer.price ? (
        <span className="bg-gaa-gold text-gaa-navy-ink font-display absolute top-3.5 right-3.5 grid size-22 rotate-6 place-content-center rounded-full text-center text-xl leading-none font-extrabold tracking-[-0.05em] md:size-29 md:text-[1.6875rem]">
          {offer.price}
          <span className="mt-0.5 block font-sans text-[13px] font-semibold tracking-normal">
            a day
          </span>
        </span>
      ) : null}
    </a>
  );
}

/** What a company can do at the airport. Every tile opens the airport website. */
export function BusinessTiles() {
  return (
    <ul className="grid grid-cols-2 gap-2.5 md:grid-cols-4 md:gap-4">
      {BUSINESS.map((offer) => (
        <li
          className={cn(
            offer.photo?.wide && "col-span-2",
            offer.photo && "md:col-span-2"
          )}
          key={offer.title}
        >
          <Tile offer={offer} />
        </li>
      ))}
    </ul>
  );
}
