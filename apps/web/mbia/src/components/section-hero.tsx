import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

/** The opening of every inner page: a green road sign over the yellow line. */
export function SectionHero({
  eyebrow,
  eyebrowHref,
  title,
  dek,
  children,
}: {
  /** The section this page is in. Shown only as the way back to it. */
  eyebrow?: string;
  eyebrowHref?: string;
  title: string;
  dek?: string;
  children?: ReactNode;
}) {
  return (
    <div className="on-dark bg-gaa-green border-gaa-yellow border-b-[6px] text-white">
      <div className="mx-auto max-w-[80rem] px-5 pt-6 pb-10 lg:pt-10 lg:pb-16">
        {eyebrow && eyebrowHref ? (
          <Link
            className="hover:text-gaa-yellow mb-3 inline-flex min-h-11 items-center font-bold underline underline-offset-[5px]"
            href={eyebrowHref as Route}
          >
            {eyebrow}
          </Link>
        ) : null}
        <h1 className="text-title max-w-[18ch] font-extrabold">{title}</h1>
        {dek ? (
          <p className="mt-5 max-w-[48ch] text-lg leading-snug lg:text-xl">
            {dek}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}
