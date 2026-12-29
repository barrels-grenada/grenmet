import { cn } from "@barrelsgd/ui/lib/utils";
import { BriefcaseBusiness, Building2, FileText, Mail } from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { AirportWindows } from "@/components/airport-windows";
import { BusinessTiles } from "@/components/business-tiles";
import { FlightPath } from "@/components/flight-path";
import { NewsList } from "@/components/news-list";
import { ProjectCards } from "@/components/project-cards";
import { SplitSection } from "@/components/split-section";
import { getAirports, getNews, getProjects } from "@/lib/content";
import { COMMUNITY, FEES_AND_RULES } from "@/lib/home";
import { pageMetadata } from "@/lib/metadata";
import { shown } from "@/lib/shown";
import { AIRPORT_SITE_URL, CONTACT, SITE_NAME, telHref } from "@/lib/site";

const LATEST_NEWS = 3;
const TEXT_LINK =
  "mt-2 inline-flex min-h-11 items-center font-bold underline decoration-2 underline-offset-[5px]";

export const metadata = {
  ...pageMetadata({
    title: SITE_NAME,
    description:
      "The statutory body responsible for the management, development and oversight of Grenada’s airports.",
    path: "/",
  }),
  // The home page is the name itself, without the "| Grenada Airports Authority" tail.
  title: { absolute: SITE_NAME },
};

// Joined as text: `cn` takes the size for a colour and drops it.
const HEAD = "font-display text-head text-gaa-navy font-extrabold";
const WRAP = "mx-auto max-w-[85rem] px-5";

const SHORTCUTS = [
  {
    label: "Fees",
    href: "#fees",
    icon: FileText,
    look: "bg-gaa-sky text-gaa-ink",
  },
  {
    label: "Business",
    href: "#business",
    icon: BriefcaseBusiness,
    look: "bg-gaa-gold text-gaa-navy-ink",
  },
  {
    label: "Projects",
    href: "#what-we-build",
    icon: Building2,
    look: "bg-gaa-coral text-gaa-navy-ink",
  },
  {
    label: "Contact",
    href: "#contact",
    icon: Mail,
    look: "bg-gaa-navy-ink dark:bg-gaa-blue text-white",
  },
] as const;

function Hero() {
  return (
    <>
      <section className="on-dark bg-gaa-blue after:bg-gaa-paper relative text-white after:absolute after:inset-x-0 after:bottom-0 after:h-18 after:rounded-t-[50%_100%]">
        <div className={cn(WRAP, "relative z-10 pt-4 md:pt-7")}>
          <h1 className="font-display max-w-[13ch] text-[clamp(2.0625rem,9.5vw,2.75rem)] leading-[1.05] font-extrabold tracking-[-0.04em] md:max-w-[20ch] md:text-[clamp(2.75rem,5.4vw,4.625rem)]">
            We manage and develop Grenada’s airports
          </h1>
          <AirportWindows airports={getAirports()} />
        </div>
      </section>
      <nav
        aria-label="On this page"
        className="mx-auto max-w-[48rem] px-5 pt-5 md:pt-8"
      >
        <ul className="grid grid-cols-4 gap-1.5">
          {SHORTCUTS.map(({ href, icon: Icon, label, look }) => (
            <li key={label}>
              <a
                className="group grid justify-items-center gap-2 text-[15px] font-bold md:text-lg"
                href={href}
              >
                <span
                  className={cn(
                    "grid size-16.5 place-items-center rounded-full transition-[scale] duration-300 group-hover:scale-105 group-active:scale-95 motion-reduce:transition-none md:size-24",
                    look
                  )}
                >
                  <Icon aria-hidden="true" className="size-7 md:size-10" />
                </span>
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

/** Round photos of travellers, with the way to the airport website. */
function Travellers() {
  return (
    <section
      aria-labelledby="flying-soon"
      className={cn(
        WRAP,
        "grid gap-5 overflow-x-clip py-9 md:grid-cols-[1.25fr_1fr] md:items-center md:gap-11 md:py-15"
      )}
    >
      <div className="bubbles relative h-87 md:h-[clamp(25rem,44vw,35.5rem)]">
        <Image
          alt="A traveller smiles at a phone over a drink"
          className="top-0 left-[-6%] w-[62%] object-[50%_30%] [--drift:14px] md:left-0"
          height={683}
          src="/images/dining.webp"
          width={1024}
        />
        <Image
          alt="A traveller lifts a suitcase from the belt"
          className="top-6 right-[-3%] w-[46%] object-[50%_40%] [--drift:44px] md:right-0"
          height={683}
          src="/images/baggage-claim.webp"
          width={1024}
        />
        <Image
          alt="A traveller walks through the baggage hall"
          className="right-[3%] bottom-0 w-[43%] object-[45%_20%] [--drift:26px]"
          height={1100}
          src="/images/traveller.webp"
          width={733}
        />
        <Image
          alt="Shops in the departure hall"
          className="bottom-0 left-[16%] w-[33%] [--drift:56px]"
          height={683}
          src="/images/shopping.webp"
          width={1024}
        />
        <span className="bg-gaa-gold top-0 left-[51%] w-11 [--drift:80px] md:w-20" />
        <span className="bg-gaa-coral bottom-8 left-[4%] w-6.5 [--drift:70px] md:w-12" />
      </div>
      <div>
        <h2 className={HEAD} id="flying-soon">
          Flying soon?
        </h2>
        <p className="mt-2 mb-4 max-w-[46ch] text-lg">
          Check-in, parking, food, shops and everything else for passengers is
          on the airport’s own website.
        </p>
        <a
          className="bg-gaa-navy text-gaa-paper inline-flex min-h-13 items-center rounded-full px-6 font-bold"
          href={AIRPORT_SITE_URL}
        >
          Go to the airport website
        </a>
      </div>
    </section>
  );
}

function Authority() {
  return (
    <section
      aria-labelledby="the-authority"
      className={cn(
        WRAP,
        "grid gap-5 py-9 md:grid-cols-[1.1fr_1fr] md:items-center md:gap-12 md:py-15"
      )}
    >
      <Image
        alt="The entrance of the Grenada Airports Authority head office at Point Salines"
        className="h-62 w-full rounded-full object-cover object-[50%_20%] md:h-[clamp(20rem,34vw,27.5rem)]"
        height={683}
        src="/images/gaa-headquarters.webp"
        width={1024}
      />
      <div>
        <h2 className={HEAD} id="the-authority">
          A public body, working in the national interest
        </h2>
        <p className="mt-3 max-w-[56ch] md:text-lg">
          The Authority was set up by law. It manages, develops and oversees the
          country’s airports.
        </p>
        <p className="mt-1 flex flex-wrap gap-x-6">
          <Link className={TEXT_LINK} href="/about">
            About the Authority
          </Link>
          <Link className={TEXT_LINK} href="/leadership">
            Leadership and governance
          </Link>
        </p>
      </div>
    </section>
  );
}

function Community() {
  return (
    <section aria-labelledby="community" className={cn(WRAP, "pb-9 md:pb-15")}>
      <h2 className={HEAD} id="community">
        Part of the community
      </h2>
      <ul className="mt-4 grid grid-cols-2 gap-2.5 md:mt-7 md:grid-cols-3 md:gap-4">
        {COMMUNITY.map(({ field, text, title }) => (
          <li
            className={cn(
              "rounded-[1.875rem] p-4 text-[15px] leading-snug md:rounded-[2.75rem] md:px-7 md:py-6.5 md:text-base",
              field
            )}
            key={title}
          >
            <h3 className="font-display mb-1 text-[1.1875rem] leading-[1.1] font-extrabold tracking-[-0.035em] md:text-[1.5625rem]">
              {title}
            </h3>
            {text}
          </li>
        ))}
      </ul>
      <Link className={TEXT_LINK} href="/about#community">
        More about our community work
      </Link>
    </section>
  );
}

function FeesAndRules() {
  return (
    <section
      aria-labelledby="fees"
      className="bg-gaa-sky rounded-[2.75rem] py-9 md:rounded-[4.5rem] md:py-15"
    >
      <div className={cn(WRAP, "md:grid md:grid-cols-[1fr_1.7fr] md:gap-10")}>
        <h2 className={HEAD} id="fees">
          Fees and rules
        </h2>
        <ul className="mt-4 grid gap-2 md:mt-0">
          {FEES_AND_RULES.map(({ href, kind, text, title }) => (
            <li key={title}>
              <a
                className="group bg-gaa-paper flex min-h-16 items-center justify-between gap-3.5 rounded-[2.125rem] py-2.5 pr-3 pl-5.5"
                href={href}
              >
                <span>
                  <strong className="block leading-tight underline-offset-4 group-hover:underline">
                    {title}
                  </strong>{" "}
                  <span className="text-gaa-muted block text-[15px] leading-snug">
                    {text}
                  </span>
                </span>
                <span className="bg-gaa-navy-ink dark:bg-gaa-blue grid size-12 shrink-0 place-items-center rounded-full text-[13px] font-bold text-white">
                  {kind}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Contact() {
  const phone = CONTACT.phones[0];
  return (
    <section
      aria-labelledby="contact"
      className="bg-gaa-gold text-gaa-navy-ink mt-9 rounded-t-[2.75rem] py-8 [--focus-ring:var(--gaa-navy-ink)] md:mt-15 md:rounded-t-[4.5rem] md:py-13"
    >
      <div className={WRAP}>
        <h2 className="font-display text-head font-extrabold" id="contact">
          Talk to the Authority
        </h2>
        <a
          className="font-display inline-block py-1 text-[clamp(1.9rem,8.8vw,5.25rem)] leading-tight font-extrabold tracking-[-0.05em] whitespace-nowrap"
          href={telHref(phone)}
        >
          {phone}
        </a>
        <ul className="mt-1 flex flex-wrap gap-x-7">
          {[CONTACT.email, CONTACT.communicationsEmail].map((email) => (
            <li key={email}>
              <a
                className="inline-flex min-h-11 items-center font-bold underline decoration-2 underline-offset-[5px]"
                href={`mailto:${email}`}
              >
                {email}
              </a>{" "}
              {email === CONTACT.communicationsEmail
                ? "for media and filming"
                : null}
            </li>
          ))}
        </ul>
        <p className="mt-1">
          Head office: {CONTACT.address.slice(1).join(", ")}
        </p>
      </div>
    </section>
  );
}

function Opening({
  title,
  text,
  href,
  action,
}: {
  readonly title: string;
  readonly text: string;
  readonly href: Route;
  readonly action: string;
}) {
  return (
    <div>
      <h2 className="font-display text-head text-gaa-navy font-extrabold">
        {title}
      </h2>
      <p className="mt-4 max-w-[44ch] text-lg">{text}</p>
      <Link className={TEXT_LINK} href={href}>
        {action}
      </Link>
    </div>
  );
}

export default function HomePage() {
  return (
    <>
      <Hero />
      <section aria-labelledby="business" className={cn(WRAP, "py-9 md:py-15")}>
        <h2 className={`${HEAD} mb-4 md:mb-7`} id="business">
          Do business with us
        </h2>
        <BusinessTiles />
      </section>
      <section
        aria-labelledby="what-we-build"
        className="on-dark bg-gaa-navy-ink dark:bg-gaa-sky rounded-[2.75rem] py-9 text-white md:rounded-[4.5rem] md:py-15"
      >
        <div className="mx-auto max-w-[85rem]">
          <h2
            className="font-display text-head mb-4.5 px-5 font-extrabold md:mb-7"
            id="what-we-build"
          >
            What we build
          </h2>
          <ProjectCards projects={getProjects()} />
        </div>
      </section>
      <Travellers />
      <section
        aria-labelledby="history"
        className="bg-gaa-sky rounded-[2.75rem] py-9 md:rounded-[4.5rem] md:py-15"
      >
        <div className={WRAP}>
          <h2 className={`${HEAD} max-w-[14ch] md:max-w-none`} id="history">
            More than 80 years of flying
          </h2>
          <FlightPath />
        </div>
      </section>
      <Authority />
      <Community />

      {shown.news ? (
        <SplitSection title="News">
          <NewsList articles={getNews().slice(0, LATEST_NEWS)} heading="h3" />
          <Link className={TEXT_LINK} href="/news">
            All news
          </Link>
        </SplitSection>
      ) : null}

      {shown.careers || shown.tenders ? (
        <div className="mx-auto grid max-w-[85rem] gap-12 px-5 py-14 sm:grid-cols-2 md:py-20">
          {shown.careers ? (
            <Opening
              action="See careers"
              href="/careers"
              text="Careers at the airports. Each position is listed with its closing date."
              title="Work with us"
            />
          ) : null}
          {shown.tenders ? (
            <Opening
              action="See tenders and notices"
              href="/tenders"
              text="Invitations to tender and public notices, with their opening and closing dates."
              title="Tenders and notices"
            />
          ) : null}
        </div>
      ) : null}

      <FeesAndRules />
      <Contact />
    </>
  );
}
