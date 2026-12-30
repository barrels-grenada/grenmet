import { cn } from "@barrelsgd/ui/lib/utils";
import { Plane } from "lucide-react";
import Image from "next/image";
import { HISTORY } from "@/lib/home";

/**
 * The history along a dotted flight path. The plane flies on as the reader scrolls;
 * it stands at the last year where the browser cannot do that or the reader wants
 * less motion (`.flight-path` in globals.css).
 */
export function FlightPath() {
  return (
    <div className="flight-path mt-5 md:mt-8">
      <span
        aria-hidden="true"
        className="flight-path-plane bg-gaa-gold text-gaa-navy-ink"
      >
        <Plane className="size-6 fill-current md:size-7" strokeWidth={1} />
      </span>
      <ol className="grid gap-3.5 pl-15 md:grid-cols-6 md:gap-4 md:pt-19 md:pl-0">
        {HISTORY.map(({ focus, image, text, year }, index) => {
          const small = index % 2 === 1;
          return (
            <li
              className={cn(
                "grid items-center gap-3.5 md:flex md:flex-col-reverse md:items-start md:justify-end md:gap-3",
                small
                  ? "grid-cols-[1fr_5.25rem] pr-5 md:pr-0"
                  : "grid-cols-[1fr_6.75rem]"
              )}
              key={year}
            >
              <p className="leading-snug">
                <strong className="font-display text-gaa-link block text-[1.875rem] leading-tight font-extrabold tracking-[-0.05em] md:text-[clamp(1.75rem,3.2vw,2.75rem)]">
                  {year}
                </strong>
                {text}
              </p>
              <Image
                alt=""
                className={cn(
                  "aspect-square w-full rounded-full border-[5px] border-white object-cover",
                  small && "md:w-[76%]"
                )}
                height={200}
                src={image}
                style={{ objectPosition: focus }}
                width={200}
              />
            </li>
          );
        })}
      </ol>
    </div>
  );
}
