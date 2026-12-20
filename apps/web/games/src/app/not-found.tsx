import Link from "next/link";
import { GamesHeader } from "@/components/games-header";

export default function NotFound() {
  return (
    <>
      <GamesHeader />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-12 lg:px-6">
        <h1 className="text-2xl font-bold">That page is not here</h1>
        <p className="text-muted-foreground mt-2">
          <Link className="underline underline-offset-4" href="/">
            Back to Barrels Games
          </Link>
        </p>
      </main>
    </>
  );
}
