import { ArrowRight } from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

export interface AirportFact {
  label: string;
  value: string;
}

/**
 * Shared template for the three airport pages: sign and photo, the facts on a
 * yellow band, the text, and links for the journey.
 */
export function AirportPage({
  name,
  tagline,
  image,
  imageAlt,
  facts,
  links,
  children,
}: {
  name: string;
  tagline: string;
  image: string;
  imageAlt: string;
  facts: AirportFact[];
  links: { label: string; href: string }[];
  children: ReactNode;
}) {
  return (
    <>
      <div className="on-dark bg-gaa-green flex flex-col text-white md:grid md:min-h-[28rem] md:grid-cols-[1.12fr_1fr] lg:min-h-[36rem]">
        <div className="order-2 flex flex-col justify-center px-5 pt-6 pb-10 md:order-1 md:py-14 md:pr-8 md:pl-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))] lg:pr-14">
          <Link
            className="hover:text-gaa-yellow mb-3 inline-flex min-h-11 w-fit items-center font-bold underline underline-offset-[5px]"
            href="/airports"
          >
            Our airports
          </Link>
          <h1 className="text-title font-extrabold">{name}</h1>
          <p className="mt-5 max-w-[44ch] text-lg leading-snug md:text-xl">
            {tagline}
          </p>
        </div>
        <div className="relative order-1 h-[min(46vh,25rem)] md:order-2 md:h-auto">
          <Image
            alt={imageAlt}
            className="object-cover"
            fill
            preload
            sizes="(min-width: 768px) 50vw, 100vw"
            src={image}
          />
        </div>
      </div>

      <div className="bg-gaa-yellow">
        <dl className="mx-auto grid max-w-[80rem] grid-cols-2 gap-x-8 gap-y-5 px-5 py-7 lg:grid-cols-4">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd className="tabular text-2xl leading-tight font-black tracking-[-0.03em] md:text-3xl">
                {fact.value}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="mx-auto grid max-w-[80rem] gap-12 px-5 py-14 md:grid-cols-[1fr_15rem] md:py-20 lg:grid-cols-[1fr_20rem]">
        <div className="prose max-w-[70ch] min-w-0">{children}</div>
        <nav aria-label="Plan your journey">
          <h2 className="text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Plan your journey
          </h2>
          <ul className="border-gaa-ink mt-4 border-t-[3px]">
            {links.map((link) => (
              <li className="border-gaa-rule border-b-2" key={link.href}>
                <Link
                  className="flex min-h-13 items-center justify-between gap-3 pt-0.5 font-bold underline-offset-[5px] hover:underline"
                  href={link.href as Route}
                >
                  {link.label}
                  <ArrowRight
                    aria-hidden="true"
                    className="text-gaa-green size-5 shrink-0"
                    strokeWidth={2.75}
                  />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </>
  );
}
