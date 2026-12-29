import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { barrelsContactHref } from "@barrelsgd/ui/lib/support";
import Link from "next/link";
import { FlagStripe } from "@/components/flag-stripe";
import { env } from "@/lib/env";

const MARKS = [
  [
    "†",
    "A contemporaneous report that matches the official record wherever it can be checked.",
  ],
  ["✱", "Not yet verified against an official record."],
  ["✱✱", "The official copy is unclear or conflicts with other sources."],
] as const;

/** Standing provenance note and the meaning of the verification marks. */
export function SiteFooter() {
  return (
    <footer className="mt-16">
      <FlagStripe />
      <div className="text-el-muted mx-auto max-w-[1240px] space-y-4 px-4 py-8 text-base leading-relaxed sm:px-6">
        <nav
          aria-label="Learning and evidence"
          className="flex flex-wrap gap-4"
        >
          <Link
            className="inline-flex min-h-11 items-center underline"
            href="/learn"
          >
            Learning guides
          </Link>
          <Link
            className="inline-flex min-h-11 items-center underline"
            href="/search"
          >
            Search the site
          </Link>
          <Link
            className="inline-flex min-h-11 items-center underline"
            href="/sources"
          >
            Sources and methods
          </Link>
          <a
            className="inline-flex min-h-11 items-center underline"
            href={barrelsContactHref(env.NEXT_PUBLIC_SITE_URL)}
          >
            Contact us
          </a>
          <PrivacyChoicesButton className="inline-flex min-h-11 cursor-pointer items-center underline" />
        </nav>
        <p>
          Elections Grenada is an independent Barrels Grenada project. It is not
          the Parliamentary Elections Office. Use PEO guidance to confirm your
          registration and polling station.
        </p>
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center">
            Evidence marks
          </summary>
          <dl className="mt-2 space-y-1">
            {MARKS.map(([mark, meaning]) => (
              <div className="flex gap-3" key={mark}>
                <dt className="text-el-ink w-6 shrink-0 font-bold">{mark}</dt>
                <dd>{meaning}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    </footer>
  );
}
