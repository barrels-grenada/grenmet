"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Image from "next/image";
import { useRef } from "react";
import { NavLink } from "@/components/nav-link";

const PHOTOS = [
  {
    href: "/at-the-airport/dine",
    title: "Eat and drink",
    text: "Before and after security",
    image: "/images/dining.webp",
    alt: "A traveller with a drink and a phone at a café table",
  },
  {
    href: "/at-the-airport/shopping",
    title: "Shop",
    text: "Spices, chocolate, rum and duty-free",
    image: "/images/shopping.webp",
    alt: "Shops in the departure hall",
  },
  {
    href: "/at-the-airport/airport-lounges",
    title: "Relax",
    text: "Lounges and free Wi-Fi",
    image: "/images/departure-lounge.webp",
    alt: "Rows of blue seats in the departure hall",
  },
] as const;

const BUTTON =
  "bg-gaa-green hover:bg-gaa-deep inline-flex size-14 cursor-pointer items-center justify-center rounded-full text-white";

/** Large photos side by side: swiped on a phone, moved with two buttons on a desk. */
export function PhotoReel() {
  const reel = useRef<HTMLUListElement>(null);
  const move = (direction: -1 | 1) => {
    const list = reel.current;
    const width = list?.firstElementChild?.clientWidth ?? 0;
    list?.scrollBy({ left: direction * width });
  };
  return (
    <section aria-labelledby="time-to-spare" className="pt-16 lg:pt-24">
      <div className="mx-auto flex max-w-[80rem] items-end justify-between gap-6 px-5">
        <h2 className="text-title font-extrabold" id="time-to-spare">
          Time to spare
        </h2>
        <div className="hidden gap-2.5 lg:flex">
          <button
            aria-label="Previous photo"
            className={BUTTON}
            onClick={() => move(-1)}
            type="button"
          >
            <ChevronLeft aria-hidden="true" className="size-7" />
          </button>
          <button
            aria-label="Next photo"
            className={BUTTON}
            onClick={() => move(1)}
            type="button"
          >
            <ChevronRight aria-hidden="true" className="size-7" />
          </button>
        </div>
      </div>
      <ul
        className="mt-6 flex snap-x snap-mandatory scroll-px-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))] [scrollbar-width:none] gap-3.5 overflow-x-auto px-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))] motion-safe:scroll-smooth lg:mt-10"
        ref={reel}
      >
        {PHOTOS.map((photo) => (
          <li
            className="relative h-[min(35rem,112vw)] w-[min(80vw,48.75rem)] shrink-0 snap-start"
            key={photo.href}
          >
            <NavLink
              className="block size-full overflow-hidden rounded-[14px] focus-visible:-outline-offset-4"
              href={photo.href}
            >
              <Image
                alt={photo.alt}
                className="object-cover"
                fill
                sizes="(min-width: 1024px) 780px, 80vw"
                src={photo.image}
              />
              <span className="absolute right-4 bottom-4 left-4 w-fit rounded-[10px] bg-white px-5 pt-4 pb-3 leading-snug">
                <strong className="block text-3xl leading-tight font-extrabold tracking-[-0.02em]">
                  {photo.title}
                </strong>
                {photo.text}
              </span>
            </NavLink>
          </li>
        ))}
      </ul>
    </section>
  );
}
