import { JsonLd } from "@barrelsgd/ui/components/json-ld";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { websiteJsonLd } from "@barrelsgd/ui/lib/seo";
import Image from "next/image";
import Link from "next/link";
import { AirportDirectory } from "@/components/airport-directory";
import { FlightBand } from "@/components/flight-band";
import { GoodToKnow } from "@/components/good-to-know";
import { JourneyLine, JourneySign } from "@/components/journey";
import { PremiumServices } from "@/components/premium-services";
import { VisitGrenada } from "@/components/visit-grenada";
import { env } from "@/lib/env";

const PRICE =
  "text-[1.625rem] leading-tight font-black tracking-[-0.04em] md:text-4xl";

function Hero() {
  return (
    <section className="on-dark bg-gaa-green flex flex-col text-white md:grid md:min-h-83 md:grid-cols-[1.15fr_1fr]">
      <div className="order-2 flex flex-col justify-center gap-3.5 px-5 pt-4.5 pb-5 md:order-1 md:gap-6 md:py-11 md:pr-8 md:pl-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))]">
        <h1 className="text-[clamp(2.25rem,5.6vw,4.875rem)] leading-none font-extrabold tracking-[-0.035em]">
          Flying out or flying in?
        </h1>
        <JourneySign />
      </div>
      <div className="relative order-1 h-42 md:order-2 md:h-auto">
        <Image
          alt="A traveller walks past the baggage belt with a suitcase at Maurice Bishop International Airport"
          className="object-cover object-[50%_27%] md:object-[46%_32%]"
          fill
          preload
          sizes="(min-width: 768px) 50vw, 100vw"
          src="/images/traveller.webp"
        />
      </div>
    </section>
  );
}

/** The rates with their limit and the number of spaces are in content/travel/parking-at-mbia.mdx. */
function Facts() {
  return (
    <section
      aria-label="Parking and money"
      className="grid md:grid-cols-[1.2fr_1fr]"
    >
      <Link
        className="bg-gaa-parking flex items-center gap-4 px-5 py-4.5 text-white [--focus-offset:-8px] [--focus-ring:white] md:gap-6 md:py-7 md:pr-8 md:pl-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))]"
        href="/travel/parking-at-mbia"
      >
        <span
          aria-hidden="true"
          className="grid size-19 shrink-0 place-items-center rounded-[14px] border-[5px] border-white pt-1.5 text-[3.875rem] leading-none font-black md:size-30 md:rounded-[20px] md:border-[7px] md:pt-2.5 md:text-[6.25rem]"
        >
          P
        </span>
        <span className="text-[15px] leading-snug md:text-[17px]">
          <span className="sr-only">Parking: </span>
          <strong className={PRICE}>EC$3.50</strong> an hour, or part of one
          <br />
          <strong className={PRICE}>EC$28</strong> per calendar day, up to a
          maximum of eight hours per day
          <br />
          About 200 spaces
        </span>
      </Link>
      <div className="bg-gaa-ink content-center px-5 py-4.5 text-white md:p-8">
        <h2 className="text-[clamp(1.4375rem,3vw,2.5rem)] leading-[1.04] font-extrabold tracking-[-0.03em]">
          No bank machine. No currency exchange.
        </h2>
        <p className="mt-1 text-[15px] leading-snug md:text-[17px]">
          Have the money you need before you come.
        </p>
      </div>
    </section>
  );
}

function Carriacou() {
  return (
    <section
      aria-labelledby="carriacou"
      className="on-dark bg-gaa-dusk relative isolate min-h-76 overflow-hidden text-white md:min-h-[27rem]"
    >
      <Image
        alt="A propeller aircraft at Herbert A. Blaize Airport on Carriacou at sunset"
        className="-z-20 object-cover object-bottom"
        fill
        sizes="100vw"
        src="/images/herbert-a-blaize.webp"
      />
      <div className="from-gaa-dusk/85 via-gaa-dusk/60 absolute inset-0 -z-10 bg-linear-to-b via-55% to-transparent" />
      <div className="mx-auto max-w-[80rem] px-5 py-6 md:py-11">
        <h2
          className="max-w-[10ch] text-[clamp(2.375rem,7vw,5.75rem)] leading-[0.98] font-black tracking-[-0.04em]"
          id="carriacou"
        >
          Carry on to Carriacou
        </h2>
        <p className="mt-2 mb-4 max-w-[36ch] text-base leading-snug md:text-xl">
          Herbert A. Blaize Airport links Carriacou and Petite Martinique with
          Grenada.
        </p>
        <Button
          asChild
          className="bg-gaa-yellow text-gaa-ink hover:bg-gaa-yellow-soft min-h-12 rounded-lg px-5 pt-0.5 text-[17px] font-extrabold"
        >
          <Link href="/airports/herbert-a-blaize">See the airport</Link>
        </Button>
      </div>
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <JsonLd
        data={websiteJsonLd({
          name: "Grenada Airports Authority",
          siteUrl: env.NEXT_PUBLIC_SITE_URL,
          description:
            "Flight information and travel guidance for Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport (CRU).",
        })}
      />
      <Hero />
      <FlightBand />
      <AirportDirectory />
      <PremiumServices />
      <GoodToKnow />
      <JourneyLine />
      <Facts />
      <VisitGrenada />
      <Carriacou />
    </>
  );
}
