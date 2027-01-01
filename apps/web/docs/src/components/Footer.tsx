"use client";
import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { barrelsContactHref } from "@barrelsgd/ui/lib/support";
import { env } from "@/lib/env";

function SmallPrint({ year }: Readonly<{ year: number }>) {
  return (
    <div className="flex flex-col items-center justify-between gap-5 border-t border-zinc-900/5 pt-8 sm:flex-row dark:border-white/5">
      <p className="text-xs text-zinc-600 dark:text-zinc-400">
        &copy; Copyright {year}. All rights reserved.
      </p>
      <div className="flex flex-wrap gap-4">
        <a
          className="inline-flex min-h-11 items-center text-sm underline"
          href={barrelsContactHref(env.NEXT_PUBLIC_SITE_URL)}
        >
          Contact support
        </a>
        <PrivacyChoicesButton className="inline-flex min-h-11 cursor-pointer items-center text-sm underline" />
      </div>
    </div>
  );
}

export function Footer({ year }: Readonly<{ year: number }>) {
  return (
    <footer className="mx-auto w-full max-w-2xl space-y-10 pb-16 lg:max-w-5xl">
      <SmallPrint year={year} />
    </footer>
  );
}
