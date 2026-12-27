import { JsonLd } from "@barrelsgd/ui/components/json-ld";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { websiteJsonLd } from "@barrelsgd/ui/lib/seo";
import Image from "next/image";
import Link from "next/link";
import { FlightBand } from "@/components/flight-band";
import { JourneyLine, JourneySign } from "@/components/journey";
import { PhotoReel } from "@/components/photo-reel";
import { env } from "@/lib/env";

function Hero() {
  return (
    <section className="on-dark bg-gaa-green flex flex-col text-white md:grid md:min-h-[min(34rem,calc(100vh-4.5rem))] md:grid-cols-[1.12fr_1fr] lg:min-h-[min(47.5rem,calc(100vh-4.5rem))]">
      <div className="order-2 flex flex-col justify-center gap-6 px-5 pt-7 pb-8 md:order-1 md:gap-8 md:py-12 md:pr-8 md:pl-[max(1.25rem,calc((100vw-80rem)/2+1.25rem))] lg:gap-10 lg:py-14 lg:pr-14">
        <h1 className="text-hero font-extrabold">Flying out or flying in?</h1>
        <JourneySign />
      </div>
      <div className="relative order-1 h-[min(46vh,25rem)] md:order-2 md:h-auto">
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

const FACT =
  "flex flex-col justify-between gap-7 px-5 py-9 md:min-h-80 lg:min-h-100 md:p-6 lg:p-9";
const FACT_TITLE =
  "text-[clamp(2rem,4vw,3.5rem)] leading-[1.02] font-extrabold tracking-[-0.03em]";

/** The rates with their limit and the number of spaces are in content/travel/parking-at-mbia.mdx. */
function Facts() {
  return (
    <section aria-label="Good to know" className="grid md:grid-cols-12">
      <Link
        className="bg-gaa-parking flex items-center gap-5 px-5 py-9 text-white focus-visible:-outline-offset-8 focus-visible:outline-white md:col-span-7 md:min-h-80 md:gap-6 md:p-6 lg:min-h-100 lg:gap-11 lg:p-9"
        href="/travel/parking-at-mbia"
      >
        <span
          aria-hidden="true"
          className="grid aspect-square w-30 shrink-0 place-items-center rounded-[22px] border-[clamp(6px,0.7vw,10px)] border-white pt-[0.09em] text-[clamp(6.75rem,17vw,14.75rem)] leading-none font-black md:w-[clamp(7.5rem,19vw,16.25rem)]"
        >
          P
        </span>
        <span className="text-lg">
          <span className="sr-only">Parking: </span>
          <strong className="block text-[clamp(2.125rem,5vw,4.25rem)] leading-none font-black tracking-[-0.045em]">
            EC$3.50
          </strong>
          an hour, or part of one
          <strong className="mt-3 block text-[clamp(2.125rem,5vw,4.25rem)] leading-none font-black tracking-[-0.045em]">
            EC$28
          </strong>
          per calendar day, up to a maximum of eight hours per day
          <span className="mt-3 block">About 200 spaces</span>
        </span>
      </Link>
      <div className={`${FACT} bg-gaa-yellow md:col-span-5`}>
        <h2 className={FACT_TITLE}>No bank machine. No currency exchange.</h2>
        <p className="max-w-[36ch] text-lg">
          Neither is at the airport. Have the money you need before you come.
        </p>
      </div>
      <div className="relative h-[74vw] md:col-span-5 md:h-auto">
        <Image
          alt="A traveller lifts a suitcase from the baggage belt"
          className="object-cover"
          fill
          sizes="(min-width: 768px) 42vw, 100vw"
          src="/images/baggage-claim.webp"
        />
      </div>
      <div
        className={`${FACT} bg-gaa-deep text-white md:col-span-7 md:justify-center`}
      >
        <h2 className={FACT_TITLE}>Red Caps carry your bags</h2>
        <p className="max-w-[36ch] text-lg">
          Find our porters in the Baggage Reclaim Hall. They take your luggage
          to your car. For help on the way in, arrange it before you travel.
        </p>
      </div>
    </section>
  );
}

function Carriacou() {
  return (
    <section
      aria-labelledby="carriacou"
      className="on-dark bg-gaa-dusk relative isolate mt-16 min-h-[42.5rem] overflow-hidden text-white md:mt-24 md:min-h-[clamp(47.5rem,62vw,62.5rem)]"
    >
      <Image
        alt="A propeller aircraft at Herbert A. Blaize Airport on Carriacou at sunset"
        className="-z-20 object-cover object-bottom"
        fill
        sizes="100vw"
        src="/images/herbert-a-blaize.webp"
      />
      <div className="from-gaa-dusk/85 via-gaa-dusk/60 absolute inset-0 -z-10 bg-linear-to-b via-45% to-transparent to-72%" />
      <div className="mx-auto max-w-[80rem] px-5 py-14 md:py-20">
        <h2 className="text-mega max-w-[9ch] font-black" id="carriacou">
          Carry on to Carriacou
        </h2>
        <p className="my-7 max-w-[40ch] text-xl">
          Herbert A. Blaize Airport links Carriacou and Petite Martinique with
          Grenada.
        </p>
        <Button
          asChild
          className="bg-gaa-yellow text-gaa-ink hover:bg-gaa-yellow-soft min-h-13 rounded-lg px-6 pt-0.5 text-[17px] font-extrabold"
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
      <JourneyLine />
      <Facts />
      <PhotoReel />
      <Carriacou />
    </>
  );
}
