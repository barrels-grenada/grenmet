import Image from "next/image";
import { NavLink } from "@/components/nav-link";
import { PREMIUM_SERVICES } from "@/lib/first-page";

/** The paid services, each with its price for one adult. */
export function PremiumServices() {
  return (
    <section
      aria-labelledby="skip-the-queue"
      className="on-dark bg-gaa-deep text-white md:grid md:grid-cols-[1fr_1.3fr]"
    >
      <div className="relative h-34 overflow-hidden rounded-b-[50%_2rem] md:h-auto md:rounded-none md:rounded-r-[8rem]">
        <Image
          alt="Rows of blue seats in the departure hall"
          className="object-cover object-[50%_60%]"
          fill
          sizes="(min-width: 768px) 45vw, 100vw"
          src="/images/departure-lounge.webp"
        />
      </div>
      <div className="px-5 pt-4.5 pb-3 md:py-9 md:pr-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))] md:pl-9">
        <h2 className="text-part font-extrabold" id="skip-the-queue">
          Skip the queue
        </h2>
        <p className="mt-0.5 text-[15px]">Prices for one adult</p>
        <ul className="mt-2.5">
          {PREMIUM_SERVICES.map((service) => (
            <li className="border-t border-white/25" key={service.title}>
              <NavLink
                className="group grid grid-cols-[1fr_auto] items-center gap-3.5 py-3 md:py-3.5"
                href={service.href}
              >
                <span>
                  <span className="block text-lg leading-tight font-extrabold underline-offset-4 group-hover:underline md:text-xl">
                    {service.title}
                  </span>{" "}
                  <span className="block text-[15px] leading-snug text-white/85">
                    {service.text}
                  </span>
                </span>
                <span className="text-gaa-yellow text-2xl font-black tracking-[-0.04em] md:text-[2.125rem]">
                  {service.price}
                </span>
              </NavLink>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
