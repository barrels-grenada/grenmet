import { cn } from "@barrelsgd/ui/lib/utils";
import Image from "next/image";
import type { GrenadaDate } from "@/lib/first-page";
import { datesFrom, PLACES_TO_SEE, WEATHER_URL } from "@/lib/first-page";

function DateLine({ date }: { readonly date: GrenadaDate }) {
  return (
    <>
      <span className="text-gaa-green text-[1.3125rem] leading-none font-black tracking-[-0.04em] md:block md:text-[clamp(1.5rem,2.7vw,2.25rem)]">
        {date.when}
      </span>{" "}
      <span className="md:mt-2 md:block">
        <span className="block text-[17px] leading-tight font-extrabold underline-offset-4 group-hover:underline">
          {date.title}
        </span>{" "}
        <span className="text-gaa-muted block text-[15px] leading-snug">
          {date.text}
        </span>
      </span>
    </>
  );
}

const DATE =
  "group grid min-h-14 grid-cols-[6.75rem_1fr] items-center gap-3 py-2.5 md:block md:pt-3.5";

/** Places, dates and the weather, for somebody who has just landed. */
export function VisitGrenada() {
  const dates = datesFrom(new Date());
  return (
    <section
      aria-labelledby="in-grenada"
      className="mx-auto max-w-[80rem] py-6 md:py-11"
    >
      <h2 className="text-part px-5 font-extrabold" id="in-grenada">
        While you&rsquo;re in Grenada
      </h2>
      <ul className="mt-3.5 flex snap-x snap-mandatory scroll-px-5 [scrollbar-width:none] gap-3 overflow-x-auto px-5 pb-1 md:mt-6 md:grid md:grid-cols-4 md:gap-4">
        {PLACES_TO_SEE.map((place) => (
          <li
            className={cn(
              "w-59 shrink-0 snap-start overflow-hidden rounded-[1.75rem] text-white md:w-auto",
              place.field
            )}
            key={place.title}
          >
            <a
              className="group block h-full pb-3.5 [--focus-offset:-5px] [--focus-ring:var(--gaa-yellow)]"
              href={place.href}
            >
              <Image
                alt=""
                className="h-37 w-full object-cover object-bottom md:h-[clamp(8.125rem,15vw,12.5rem)]"
                height={200}
                src={place.image}
                width={320}
              />
              <span className="mx-4.5 mt-3 block text-[1.1875rem] leading-tight font-extrabold tracking-[-0.02em] underline-offset-4 group-hover:underline">
                {place.title}
              </span>{" "}
              <span className="mx-4.5 mt-0.5 block text-[15px] leading-snug">
                {place.text}
              </span>
            </a>
          </li>
        ))}
      </ul>
      <div className="px-5">
        {dates.length > 0 ? (
          <>
            <h3 className="mt-6 text-2xl leading-tight font-extrabold tracking-[-0.03em] md:mt-9 md:text-3xl">
              Coming up
            </h3>
            <ul className="mt-2 md:mt-3.5 md:grid md:grid-cols-3 md:gap-6">
              {dates.map((date) => (
                <li
                  className="border-gaa-rule md:border-gaa-ink border-b md:border-t-[3px] md:border-b-0"
                  key={date.title}
                >
                  {date.href ? (
                    <a className={DATE} href={date.href}>
                      <DateLine date={date} />
                    </a>
                  ) : (
                    <div className={DATE}>
                      <DateLine date={date} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <a
          className="group mt-4 block rounded-3xl bg-[#d9eefb] px-5 py-3.5 md:mt-6 md:px-6 md:py-4"
          href={WEATHER_URL}
        >
          <span className="block text-lg leading-tight font-extrabold underline-offset-4 group-hover:underline">
            What&rsquo;s the weather like?
          </span>{" "}
          <span className="block text-[15px] leading-snug">
            The forecast of the Grenada Meteorological Service
          </span>
        </a>
      </div>
    </section>
  );
}
