import type { Metadata, Route } from "next";
import Link from "next/link";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = { title: "Not done" };

// Per-person page: never prerendered or cached.
export const dynamic = "force-dynamic";

const PATH = /^\/[\w-]+(?:\/[\w-]+)*$/u;

/** The answer to a form that was not sent by the person signed in (`lib/page-session.ts`). */
export default async function NotDonePage({
  searchParams,
}: {
  searchParams: Promise<{ back?: string | string[] }>;
}) {
  const { back } = await searchParams;
  const target = typeof back === "string" && PATH.test(back) ? back : "/";
  const session = await requireSession(target);
  const name = session.name ?? session.email;
  return (
    <main
      className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-6"
      id="main-content"
    >
      <h1 className="text-2xl font-semibold tracking-tight">Not done</h1>
      <p>
        Nothing was saved or sent. {name} is signed in now, and the form came
        from a page that somebody else opened or that is out of date.
      </p>
      <p>
        Not {name}? Sign out and sign in as yourself first. Then open the page
        and fill in the form again.
      </p>
      <p>
        <Link className="underline" href={target as Route} prefetch={false}>
          Open the page again
        </Link>
      </p>
    </main>
  );
}
