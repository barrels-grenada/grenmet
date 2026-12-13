import { JsonLd } from "@barrelsgd/ui/components/json-ld";
import { websiteJsonLd } from "@barrelsgd/ui/lib/seo";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import { ClosestContests } from "@/components/constituencies/closest-contests";
import { HouseMap } from "@/components/constituencies/house-map";
import { ConstituencySearch } from "@/components/constituency-search";
import {
  DeclaredSummary,
  DeclaredWatch,
} from "@/components/election/declared-result";
import { ElectionStatus } from "@/components/election/election-status";
import { ElectionTimeline } from "@/components/election/election-timeline";
import { FlagStripe } from "@/components/flag-stripe";
import { ElectionUpdates } from "@/components/home/election-updates";
import { HouseStrip } from "@/components/home/house-strip";
import { HowToVote } from "@/components/home/how-to-vote";
import { RaceInBrief } from "@/components/home/race-in-brief";
import { SeatHistory } from "@/components/home/seat-history";
import { PageLearning } from "@/components/learn/page-learning";
import { PartyDot } from "@/components/party-chip";
import { Photo } from "@/components/photo";
import { Section } from "@/components/section";
import { SourceLink } from "@/components/source-link";
import { COVERAGE } from "@/data/coverage";
import {
  calendarFrom,
  declaredHouse,
  declaredResult,
  seatOutlook,
  updateEvents,
} from "@/data/election-2026";
import { GUIDES } from "@/data/learning";
import { campaign, geo, results } from "@/data/load";
import { nationalResult } from "@/data/model";
import type { PhotoId } from "@/data/photos";
import { env } from "@/lib/env";
import { formatIsoDate } from "@/lib/format";

const HISTORY = [
  {
    href: "/results",
    title: "Results",
    body: "Results since 1951, maps from 1972, and polling divisions from 2013.",
  },
  {
    href: "/elections",
    title: "Every election",
    body: "All 18 general elections from 1951 (2026 provisional) and both referendums, with every candidate’s votes.",
  },
  {
    href: "/trends",
    title: "Trends",
    body: "Learn why votes, seats and turnout tell different stories.",
  },
  {
    href: "/how-close",
    title: "How close was it?",
    body: "A swing calculator, and where the votes moved in every polling division.",
  },
] as const;

/** "Thursday 5 November" for an ISO date. */
function weekdayDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
    weekday: "long",
  });
}

const LABEL = "font-semibold text-sm text-el-muted uppercase tracking-[0.07em]";

/**
 * The front page, laid out like an election hub before polling day: the
 * state of the race, the seats that decide it, the forecast, how to vote,
 * and the way into the history.
 */
/** The hero photo; the updates feed skips a lead photo that repeats it. */
type Calendar = ReturnType<typeof calendarFrom>;
interface KeyDate {
  label: string;
  strong?: boolean;
  value: string;
}

const nominationValue = (calendar: Calendar) =>
  calendar.nominationDay
    ? formatIsoDate(calendar.nominationDay)
    : "To be proclaimed";

/** Once polling day is set: dissolution (if any), nomination, police poll, polling. */
function datesWithPollingDay(
  calendar: Calendar,
  pollingDay: string
): KeyDate[] {
  return [
    ...(calendar.dissolved
      ? [
          {
            label: "Parliament dissolved",
            value: formatIsoDate(calendar.dissolved),
          },
        ]
      : []),
    { label: "Nomination day", value: nominationValue(calendar) },
    ...(calendar.policePollingDay
      ? [
          {
            label: "Police special poll",
            value: formatIsoDate(calendar.policePollingDay),
          },
        ]
      : []),
    { label: "Polling day", strong: true, value: formatIsoDate(pollingDay) },
  ];
}

/** Before polling day is set: dissolution or nomination, announcement, polling. */
function datesBeforePollingDay(calendar: Calendar): KeyDate[] {
  const first: KeyDate =
    calendar.dissolved && !calendar.nominationDay
      ? {
          label: "Parliament dissolved",
          value: formatIsoDate(calendar.dissolved),
        }
      : { label: "Nomination day", value: nominationValue(calendar) };
  return [
    first,
    {
      label: "Announcement expected",
      value: formatIsoDate(calendar.announcement),
    },
    { label: "Polling day", value: "To be announced" },
  ];
}

// Three or four slots: once Parliament is dissolved, that date replaces nomination
// day until nomination day is proclaimed; once polling day is set, the
// dissolution replaces the expected announcement.
function keyDates(calendar: Calendar): KeyDate[] {
  return calendar.pollingDay
    ? datesWithPollingDay(calendar, calendar.pollingDay)
    : datesBeforePollingDay(calendar);
}

const HERO_PHOTO: PhotoId = "parliament";

export default function FrontPage() {
  const calendar = calendarFrom(campaign, results);
  const seats = seatOutlook(results, campaign);
  const declared = declaredResult(results, campaign);
  const result2022 = nationalResult(results, "2022");
  const result2026 = declared ? nationalResult(results, "2026") : null;
  const house = declared ? declaredHouse(seats, declared) : seats;
  const crossed = seats.filter((s) => s.sitting.was);

  const dates = keyDates(calendar);

  return (
    <>
      <JsonLd
        data={websiteJsonLd({
          name: "Elections Grenada",
          siteUrl: env.NEXT_PUBLIC_SITE_URL,
          description:
            "Sourced explanations, historical results and guided statistical tools for Grenada's elections.",
        })}
      />
      <section className="mx-auto grid max-w-[1240px] items-start gap-x-14 gap-y-6 px-4 pt-8 sm:px-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div>
          <FlagStripe className="mb-4 h-1.5 w-16" />
          <p className="text-el-ink-2 text-base leading-relaxed font-semibold tracking-[0.08em] uppercase">
            Grenada general election 2026
            {calendar.pollingDay && ` · ${weekdayDate(calendar.pollingDay)}`}
          </p>
          <h1 className="mt-2.5 text-[clamp(2rem,4.6vw,3.25rem)] leading-[1.05] font-bold tracking-[-0.022em]">
            {declared ? (
              "Provisional results: Grenada’s 2026 general election"
            ) : (
              <ElectionStatus
                calendar={calendar}
                fallback="Grenada’s 2026 general election"
              />
            )}
          </h1>
          {declared ? (
            <div className="mt-4 max-w-[56ch]">
              <DeclaredSummary result={declared} />
            </div>
          ) : (
            <p className="text-el-ink-2 mt-3 max-w-[56ch] font-serif text-lg leading-normal">
              Fifteen constituencies choose the next House of Representatives.
              Follow the campaign, explore your constituency, and compare the
              election with Grenada’s history.
            </p>
          )}
          <div className="mt-5 grid gap-3 sm:flex sm:flex-wrap">
            <Link
              className="bg-el-ink text-el-paper inline-flex h-11 items-center justify-center rounded-md px-5 font-semibold hover:opacity-90"
              href={declared ? "/2026#results" : "/make-your-map"}
            >
              {declared
                ? "Results in all 15 constituencies →"
                : "Make your own map →"}
            </Link>
            <Link
              className="border-el-ink hover:bg-el-paper-2 inline-flex h-11 items-center justify-center rounded-md border px-5 font-semibold"
              href="/learn"
            >
              Understand the election
            </Link>
          </div>
          <dl className="border-el-ink mt-8 max-w-md border-t-2">
            {dates.map((d) => (
              <div
                className={cn(
                  "border-el-rule flex flex-wrap items-baseline justify-between gap-x-6 border-b py-3",
                  d.strong && "bg-el-flag-gold-tint px-3"
                )}
                key={d.label}
              >
                <dt className={LABEL}>{d.label}</dt>
                <dd className="font-serif text-lg leading-tight font-bold">
                  {d.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="min-w-0">
          <Photo
            id={HERO_PHOTO}
            priority
            ratio="aspect-[3/2]"
            sizes="(max-width: 1024px) 100vw, 560px"
          />
          <div className="bg-el-flag-gold-tint mt-5">
            <FlagStripe />
            <div className="px-5 py-5">
              <HouseStrip
                seats={house}
                title={declared ? "The new House · provisional" : undefined}
              />
            </div>
          </div>
        </div>
      </section>

      <Section
        id="updates"
        more={{ href: "/updates", label: "All updates" }}
        title="Election updates"
      >
        <ElectionUpdates
          coverage={COVERAGE}
          events={updateEvents(campaign)}
          graphics={{
            "election-timeline": <ElectionTimeline calendar={calendar} />,
          }}
          hidePhoto={HERO_PHOTO}
        />
      </Section>

      <div className="mx-auto max-w-[1240px] px-4 pt-6 sm:px-6">
        <PageLearning topic="election" />
      </div>

      <Section
        id="race"
        more={{
          href: "/candidates",
          label: declared ? "Who stood" : "Who is standing",
        }}
        title={declared ? "The parties in brief" : "The race in brief"}
      >
        <RaceInBrief
          campaign={campaign}
          result2022={result2022}
          result2026={result2026}
          seats={seats}
        />
      </Section>

      <Section
        id="start-learning"
        intro="Follow the election with the knowledge to interpret it. Start with one question."
        more={{ href: "/learn", label: "All learning guides" }}
        title="Understand what happens next"
      >
        <div className="grid gap-6 md:grid-cols-3">
          {GUIDES.slice(0, 3).map((guide) => (
            <article className="border-el-rule border-t pt-4" key={guide.slug}>
              <h3 className="font-serif text-xl font-bold">
                <Link className="hover:underline" href={`/learn/${guide.slug}`}>
                  {guide.question}
                </Link>
              </h3>
              <p className="text-el-ink-2 mt-2 text-base leading-relaxed">
                {guide.answer}
              </p>
            </article>
          ))}
        </div>
      </Section>

      <Section
        id="watch"
        more={{ href: "/constituencies", label: "All 15 constituencies" }}
        title={declared ? "Who won each seat" : "Seats to watch"}
      >
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
          <HouseMap
            className="max-w-xl"
            geo={geo}
            label={
              declared
                ? "Party that won each seat in 2026 (provisional)"
                : undefined
            }
            seats={house}
          />
          <div className="space-y-6">
            {declared ? (
              <DeclaredWatch result={declared} />
            ) : (
              <div>
                <h3 className={LABEL}>Closest in 2022 · winning margin</h3>
                <div className="mt-2">
                  <ClosestContests count={4} seats={seats} />
                </div>
              </div>
            )}
            {!declared && crossed.length > 0 && (
              <div>
                <h3 className={LABEL}>Changed hands since 2022</h3>
                <ul className="divide-el-rule border-el-rule mt-2 divide-y border-y text-base">
                  {crossed.map((s) => (
                    <li className="py-2.5" key={s.code}>
                      <Link
                        className="font-serif font-semibold hover:underline"
                        href={s.href as Route}
                      >
                        {s.name}
                      </Link>
                      <span className="text-el-muted block text-base">
                        <PartyDot party={s.sitting.party} />
                        {s.sitting.name}: elected {s.sitting.was} in 2022, now{" "}
                        {s.sitting.party}
                        {campaign.sitting[s.code] && (
                          <>
                            {" · "}
                            <SourceLink
                              id={campaign.sitting[s.code]?.src ?? ""}
                              sources={campaign.sources}
                            />
                          </>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </Section>

      <Section
        id="experiments"
        more={{
          href: "/learn/polls-and-predictions",
          label: "Learn about uncertainty",
        }}
        title="Test an idea, understand the uncertainty"
      >
        <p className="text-el-ink-2 max-w-prose leading-relaxed">
          What changes when support moves between parties? Explore a scenario,
          inspect the assumptions, and compare it with recorded results. A
          model’s output is not an official prediction.
        </p>
        <div className="mt-4 flex flex-wrap gap-5">
          <Link className="underline underline-offset-4" href="/how-close">
            Try the swing calculator
          </Link>
          <Link className="underline underline-offset-4" href="/make-your-map">
            Make your map
          </Link>
          <Link className="underline underline-offset-4" href="/forecast">
            Inspect the model and its backtests
          </Link>
        </div>
      </Section>

      <Section id="vote" title="Your vote">
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="border-el-rule bg-el-paper-2 border p-4 sm:p-6">
            <h3 className="text-xl font-bold">Find your constituency</h3>
            <p className="text-el-ink-2 mt-1 text-base leading-relaxed">
              Type your village, a polling station, your constituency or your
              MP’s name.
            </p>
            <ConstituencySearch className="mt-3" size="large" />
          </div>
          <div>
            <h3 className="text-xl font-bold">How to register</h3>
            <div className="mt-2">
              <HowToVote />
            </div>
          </div>
        </div>
      </Section>

      <Section id="history" title="How Grenada has voted">
        <div className="mb-8">
          <SeatHistory results={results} />
        </div>
        <nav
          aria-label="Election history"
          className="border-el-rule bg-el-rule grid gap-px border sm:grid-cols-2 lg:grid-cols-4"
        >
          {HISTORY.map((item) => (
            <Link
              className="bg-background hover:bg-el-paper-2 block p-4"
              href={item.href}
              key={item.href}
            >
              <b className="block font-serif text-lg font-semibold">
                {item.title}
              </b>
              <span className="text-el-ink-2 text-base">{item.body}</span>
            </Link>
          ))}
        </nav>
      </Section>
    </>
  );
}
