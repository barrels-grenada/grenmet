import Link from "next/link";
import { GamesHeader } from "@/components/games-header";

export default function HomePage() {
  return (
    <>
      <GamesHeader />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 lg:px-6">
        <h1 className="text-3xl font-extrabold tracking-tight">
          Barrels Games
        </h1>
        <p className="text-muted-foreground mt-3 text-lg">
          Games from Barrels, built for a room full of people. Barrels Bingo is
          first.
        </p>
        <section aria-labelledby="bingo-heading" className="mt-10">
          <div className="border-border bg-card rounded-xl border p-6">
            <h2 className="text-xl font-bold" id="bingo-heading">
              Barrels Bingo
            </h2>
            <p className="text-muted-foreground mt-2">
              A fast, theatrical live bingo for event nights: a projector view
              for the room and a control desk for the host. It runs in your
              browser on one device or two.
            </p>
            <ul className="mt-5 flex flex-wrap gap-3">
              <li>
                <Link
                  className="bg-primary text-primary-foreground focus-visible:ring-ring inline-flex min-h-11 items-center rounded-full px-5 text-sm font-semibold focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
                  href="/bingo"
                >
                  Open the projector
                </Link>
              </li>
              <li>
                <Link
                  className="border-border text-foreground hover:bg-muted focus-visible:ring-ring inline-flex min-h-11 items-center rounded-full border px-5 text-sm font-semibold focus-visible:ring-2 focus-visible:outline-none"
                  href="/bingo/control"
                >
                  Open the control desk
                </Link>
              </li>
            </ul>
          </div>
        </section>
        <p className="text-muted-foreground mt-8 text-sm">
          You can view and play without an account. Sign in to keep anything
          saved or scored: scores and saved events need a Barrels account.
        </p>
      </main>
    </>
  );
}
