import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { AirportCode } from "@/components/airport-code";
import { SectionHero } from "@/components/section-hero";

export const metadata: Metadata = {
  title: "Our Airports",
  description:
    "The Grenada Airports Authority manages Maurice Bishop International Airport and Herbert A. Blaize Airport, and preserves the story of historic Pearls Airport.",
};

const AIRPORTS_LIST = [
  {
    href: "/airports/mbia",
    code: "GND",
    name: "Maurice Bishop International Airport",
    blurb:
      "Grenada's international gateway at Point Salines, connecting the island with North America, the UK and the Caribbean since 1984.",
    image: "/images/mbia-aerial.webp",
    alt: "Aerial view of Maurice Bishop International Airport",
  },
  {
    href: "/airports/herbert-a-blaize",
    code: "CRU",
    name: "Herbert A. Blaize Airport, Carriacou",
    blurb:
      "The regional hub near Hillsborough linking Carriacou and Petite Martinique with Grenada — now being upgraded for night operations.",
    image: "/images/herbert-a-blaize.webp",
    alt: "A propeller aircraft at Herbert A. Blaize Airport on Carriacou at sunset",
  },
  {
    href: "/airports/pearls",
    code: "Historic",
    name: "Pearls Airport",
    blurb:
      "Grenada's first airport near Grenville — closed in 1984, alive today as a heritage site and cultural venue.",
    image: "/images/pearls.jpg",
    alt: "The historic Pearls Airport site",
  },
] as const;

export default function AirportsPage() {
  return (
    <>
      <SectionHero
        dek="Two working airports and one historic site tell the story of Grenada's aviation — managed and developed by the Grenada Airports Authority."
        title="Our airports"
      />
      <ul className="mx-auto max-w-[80rem] space-y-14 px-5 py-14 lg:space-y-20 lg:py-20">
        {AIRPORTS_LIST.map((airport) => (
          <li key={airport.href}>
            <Link
              className="group grid items-center gap-6 md:grid-cols-[3fr_2fr] md:gap-12"
              href={airport.href}
            >
              <Image
                alt={airport.alt}
                className="aspect-3/2 w-full rounded-[14px] object-cover"
                height={600}
                src={airport.image}
                width={900}
              />
              <div>
                <AirportCode code={airport.code} />
                <h2 className="text-sign mt-5 font-extrabold decoration-[3px] underline-offset-[6px] group-hover:underline">
                  {airport.name}
                </h2>
                <p className="text-gaa-muted mt-3 max-w-[44ch] text-lg">
                  {airport.blurb}
                </p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
