import { Suspense } from "react";
import { GrenadaInData } from "@/components/home/data-sections";
import { Discover } from "@/components/home/discover";
import { HomeSection } from "@/components/home/home-section";
import {
  Explained,
  ForecastDesk,
  Stories,
} from "@/components/home/live-sections";
import { WeatherNow } from "@/components/home/weather-now";

function Loading({ title }: { title: string }) {
  return (
    <HomeSection kicker="Loading" title={title}>
      {/* Tall enough to hold the cards that replace it, so the sections and
          the footer below do not jump when they arrive (#2444). */}
      <p aria-busy="true" className="min-h-96" role="status">
        Loading…
      </p>
    </HomeSection>
  );
}

/**
 * The sections under the hero, in the order a visitor's questions come: what is
 * it like now (pictures), what does the forecaster say (the desk blog), how does
 * it compare (figures at a glance), then stories, play and help. Looking,
 * reading and glancing take turns, so no two rows of articles stand together
 * (owner, 23 Dec 2026). The alerts sign-up lives at the top of the footer.
 * Backgrounds alternate surface / white in this order. Shared by the home page
 * and the dated forecast days, so picking a day in the strip swaps only the
 * hero's selection and keeps the page like a tab.
 */
export function HomeSections() {
  return (
    <>
      <WeatherNow />
      <Suspense fallback={<Loading title="From the forecast desk" />}>
        <ForecastDesk />
      </Suspense>
      <GrenadaInData />
      <Suspense fallback={<Loading title="Weather news" />}>
        <Stories />
      </Suspense>
      <Discover />
      <Explained />
    </>
  );
}
