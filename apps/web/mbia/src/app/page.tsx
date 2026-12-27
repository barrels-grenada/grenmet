import { JsonLd } from "@barrelsgd/ui/components/json-ld";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { websiteJsonLd } from "@barrelsgd/ui/lib/seo";
import { cn } from "@barrelsgd/ui/lib/utils";
import {
  ArrowRight,
  CarFront,
  CircleParking,
  PlaneLanding,
  PlaneTakeoff,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { HomeFlightBoard } from "@/components/home-flight-board";
import { getNews } from "@/lib/content";
import { formatDate } from "@/lib/content-utils";
import { env } from "@/lib/env";
import { QUICK_TASKS } from "@/lib/nav";

const QUICK_TASK_ICONS = [PlaneLanding, PlaneTakeoff, CarFront, CircleParking];

const AIRPORT_CARDS = [
  {
    href: "/airports/mbia",
    code: "GND",
    name: "Maurice Bishop International Airport",
    blurb:
      "Grenada's international gateway at Point Salines — direct connections to North America, the UK and the Caribbean.",
    image: "/images/mbia-terminal-sea.jpg",
    alt: "Maurice Bishop International Airport terminal with the Caribbean Sea beyond",
  },
  {
    href: "/airports/herbert-a-blaize",
    code: "CRU",
    name: "Herbert A. Blaize Airport, Carriacou",
    blurb:
      "Your passage to paradise — the regional hub linking Carriacou and Petite Martinique with Grenada and beyond.",
    image: "/images/lauriston.jpg",
    alt: "Herbert A. Blaize Airport runway beside the sea on Carriacou",
  },
  {
    href: "/airports/pearls",
    code: "Historic",
    name: "Pearls Airport",
    blurb:
      "Grenada's first airport, near Grenville — no longer in operation, but a living piece of our aviation history.",
    image: "/images/pearls.jpg",
    alt: "The historic Pearls Airport site with remnants of old aircraft",
  },
] as const;

const EXPERIENCE_CARDS = [
  {
    href: "/at-the-airport/dine",
    title: "Dine",
    blurb: "Local flavours and casual bites before you board.",
    image: "/images/dining.jpg",
    alt: "Café seating at Maurice Bishop International Airport",
  },
  {
    href: "/at-the-airport/shopping",
    title: "Shop",
    blurb: "Duty-free, spices, crafts and last-minute gifts.",
    image: "/images/shopping.jpg",
    alt: "Duty-free shopping hall at MBIA",
  },
  {
    href: "/at-the-airport/airport-lounges",
    title: "Relax",
    blurb: "Executive, VIP diplomatic and jet-centre lounges.",
    image: "/images/departure-lounge.jpg",
    alt: "Departure lounge seating at MBIA",
  },
] as const;

/** The same airlines and addresses as content/travel/airlines-serving.mdx. */
const AIRLINES = [
  ["American Airlines", "https://www.aa.com"],
  ["JetBlue", "https://www.jetblue.com"],
  ["Virgin Atlantic", "https://www.virginatlantic.com"],
  ["British Airways", "https://www.britishairways.com"],
  ["Air Canada", "https://www.aircanada.com"],
  ["WestJet", "https://www.westjet.com"],
  ["Caribbean Airlines", "https://www.caribbean-airlines.com"],
  ["interCaribbean Airways", "https://www.intercaribbean.com/"],
  ["Sunrise Airways", "https://www.sunriseairways.net"],
  ["SVG Air", "https://flysvgair.com/"],
  ["LIAT Air", "https://www.flyliatair.com/"],
] as const;

function Hero() {
  return (
    <div className="bg-gaa-navy-ink relative isolate overflow-hidden">
      <JsonLd
        data={websiteJsonLd({
          name: "Grenada Airports Authority",
          siteUrl: env.NEXT_PUBLIC_SITE_URL,
          description:
            "Flight information and travel guidance for Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport (CRU).",
        })}
      />
      <Image
        alt="Aerial view of Maurice Bishop International Airport between the hills and the Caribbean Sea"
        className="absolute inset-0 size-full object-cover"
        fill
        preload
        sizes="100vw"
        src="/images/hero-mbia-aerial.jpg"
      />
      <div className="from-gaa-navy-ink via-gaa-navy-ink/60 to-gaa-navy-ink/20 absolute inset-0 bg-linear-to-t" />
      <div className="from-gaa-navy-ink/70 max-sm:to-gaa-navy-ink/50 absolute inset-0 bg-linear-to-r to-transparent" />
      <div className="relative mx-auto flex min-h-[70vh] max-w-7xl flex-col justify-end px-4 pt-32 pb-40 lg:px-8">
        <p className="text-gaa-gold text-xs font-semibold tracking-[0.25em] uppercase sm:text-sm">
          Grenada Airports Authority
        </p>
        <h1 className="font-display mt-4 max-w-3xl text-4xl leading-[1.05] font-bold text-white sm:text-5xl lg:text-6xl">
          Gateway to the Spice of the Caribbean
        </h1>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-white/80">
          Connecting you to Grenada, Carriacou &amp; Petite Martinique — and the
          world beyond.
        </p>
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Button
            asChild
            className="bg-gaa-gold text-gaa-navy-ink hover:bg-gaa-gold-deep gap-2 font-semibold"
            size="touch"
          >
            <Link href="/flights">
              <PlaneTakeoff aria-hidden="true" className="size-4" />
              Flight Information
            </Link>
          </Button>
          <Button
            asChild
            className="border-white/40 bg-white/10 text-white backdrop-blur hover:bg-white/20"
            size="touch"
            variant="outline"
          >
            <Link href="/travel">Plan Your Travel</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function QuickTasks() {
  return (
    <div className="mx-auto grid max-w-7xl gap-4 px-4 sm:grid-cols-2 lg:grid-cols-4 lg:px-8">
      {QUICK_TASKS.map((task, i) => {
        const Icon = QUICK_TASK_ICONS[i] ?? ArrowRight;
        return (
          <Link
            className="group border-gaa-rule hover:border-gaa-sea/40 flex items-start gap-4 rounded-2xl border bg-white p-5 transition-[translate,box-shadow,border-color] hover:-translate-y-0.5 hover:shadow-lg"
            href={task.href as Route}
            key={task.href}
          >
            <span className="bg-gaa-mist text-gaa-navy group-hover:bg-gaa-navy rounded-xl p-3 transition-colors group-hover:text-white">
              <Icon aria-hidden="true" className="size-5" />
            </span>
            <span>
              <span className="font-display text-gaa-navy block font-semibold">
                {task.label}
              </span>
              <span className="text-gaa-muted mt-1 block text-sm leading-snug">
                {task.description}
              </span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}

function SectionHeading({
  eyebrow,
  title,
  href,
  linkLabel,
  onMist = false,
}: {
  onMist?: boolean;
  eyebrow: string;
  title: string;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <p
          className={cn(
            "text-xs font-semibold tracking-[0.2em] uppercase",
            onMist ? "text-gaa-navy" : "text-gaa-sea"
          )}
        >
          {eyebrow}
        </p>
        <h2 className="font-display text-gaa-navy mt-2 text-3xl font-bold sm:text-4xl">
          {title}
        </h2>
        <div className="bg-gaa-gold mt-4 h-1 w-16 rounded-full" />
      </div>
      {href && linkLabel ? (
        <Link
          className={cn(
            "flex min-h-11 items-center gap-1.5 text-sm font-medium",
            onMist
              ? "text-gaa-navy hover:underline"
              : "text-gaa-sea hover:text-gaa-navy"
          )}
          href={href as Route}
        >
          {linkLabel}
          <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      ) : null}
    </div>
  );
}

function Airports() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-20 lg:px-8">
      <SectionHeading
        eyebrow="Our Airports"
        title="Three airports, one story"
      />
      <div className="grid gap-6 md:grid-cols-3">
        {AIRPORT_CARDS.map((airport) => (
          <Link
            className="group border-gaa-rule overflow-hidden rounded-2xl border bg-white transition-[translate,box-shadow,border-color] hover:-translate-y-1 hover:shadow-xl"
            href={airport.href}
            key={airport.href}
          >
            <div className="relative aspect-[3/2] overflow-hidden">
              <Image
                alt={airport.alt}
                className="object-cover transition-transform duration-500 group-hover:scale-105"
                fill
                sizes="(min-width: 768px) 33vw, 100vw"
                src={airport.image}
              />
              <span className="bg-gaa-navy-ink/85 absolute top-4 left-4 rounded-full px-3 py-1 text-xs font-semibold text-white backdrop-blur">
                {airport.code}
              </span>
            </div>
            <div className="p-6">
              <h3 className="font-display text-gaa-navy text-lg leading-snug font-semibold">
                {airport.name}
              </h3>
              <p className="text-gaa-muted mt-2 text-sm leading-relaxed">
                {airport.blurb}
              </p>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

function Experience() {
  return (
    <section className="bg-gaa-mist">
      <div className="mx-auto max-w-7xl px-4 py-20 lg:px-8">
        <SectionHeading
          eyebrow="At the Airport"
          href="/at-the-airport"
          linkLabel="Everything at the airport"
          onMist
          title="Arrive early, enjoy it"
        />
        <div className="grid gap-6 md:grid-cols-3">
          {EXPERIENCE_CARDS.map((card) => (
            <Link
              className="group relative aspect-[4/3] overflow-hidden rounded-2xl"
              href={card.href}
              key={card.href}
            >
              <Image
                alt={card.alt}
                className="object-cover transition-transform duration-500 group-hover:scale-105"
                fill
                sizes="(min-width: 768px) 33vw, 100vw"
                src={card.image}
              />
              <div className="from-gaa-navy-ink/90 via-gaa-navy-ink/30 absolute inset-0 bg-linear-to-t to-transparent" />
              <div className="absolute right-0 bottom-0 left-0 p-6">
                <h3 className="font-display text-xl font-bold text-white">
                  {card.title}
                </h3>
                <p className="mt-1 text-sm text-white/80">{card.blurb}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function Airlines() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-20 lg:px-8">
      <SectionHeading eyebrow="Our Partners" title="Airlines serving Grenada" />
      <ul className="grid grid-cols-2 gap-x-6 sm:grid-cols-3 lg:grid-cols-4">
        {AIRLINES.map(([name, href]) => (
          <li className="border-gaa-rule border-b" key={name}>
            <a
              className="font-display text-gaa-navy flex min-h-14 items-center font-semibold underline-offset-4 hover:underline"
              href={href}
            >
              {name}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LatestNews() {
  const news = getNews().slice(0, 3);
  if (news.length === 0) {
    return null;
  }
  return (
    <section className="bg-gaa-mist">
      <div className="mx-auto max-w-7xl px-4 py-20 lg:px-8">
        <SectionHeading
          eyebrow="News & Media"
          href="/news"
          linkLabel="All news"
          onMist
          title="Latest from the GAA"
        />
        <div className="grid gap-6 md:grid-cols-3">
          {news.map((post) => (
            <Link
              className="group border-gaa-rule flex flex-col rounded-2xl border bg-white p-6 transition-[translate,box-shadow,border-color] hover:-translate-y-0.5 hover:shadow-lg"
              href={`/news/${post.slug}`}
              key={post.slug}
            >
              <time className="text-gaa-muted text-xs">
                {formatDate(post.publishedAt)}
              </time>
              <h3 className="font-display text-gaa-navy group-hover:text-gaa-sea mt-2 flex-1 text-lg leading-snug font-semibold">
                {post.title}
              </h3>
              <p className="text-gaa-muted mt-3 line-clamp-3 text-sm leading-relaxed">
                {post.dek}
              </p>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}

function BusinessBand() {
  return (
    <section className="bg-gaa-navy-ink">
      <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-8 px-4 py-16 lg:flex-row lg:items-center lg:px-8">
        <div>
          <p className="text-gaa-gold text-xs font-semibold tracking-[0.2em] uppercase">
            Business &amp; Partners
          </p>
          <h2 className="font-display mt-3 max-w-xl text-3xl font-bold text-white">
            Do business with Grenada&rsquo;s airports
          </h2>
          <p className="mt-3 max-w-xl text-white/70">
            Aviation support services, cargo, advertising, commercial space and
            air service development — partner with the GAA.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button
            asChild
            className="bg-gaa-gold text-gaa-navy-ink hover:bg-gaa-gold-deep gap-2 font-semibold"
            size="touch"
          >
            <Link href="/business">Business services</Link>
          </Button>
          <Button
            asChild
            className="border-white/40 bg-transparent text-white hover:bg-white/10"
            size="touch"
            variant="outline"
          >
            <Link href="/contact">Contact us</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <Hero />
      <div className="relative z-10 mx-auto -mt-24 max-w-5xl px-4 lg:px-8">
        <HomeFlightBoard />
      </div>
      <div className="py-16">
        <QuickTasks />
      </div>
      <Airports />
      <Experience />
      <Airlines />
      <LatestNews />
      <BusinessBand />
    </>
  );
}
