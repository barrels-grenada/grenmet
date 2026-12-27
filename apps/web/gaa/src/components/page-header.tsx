import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

/** Title band of every page below the home page. */
export function PageHeader({
  title,
  lead,
  back,
  children,
}: {
  readonly title: string;
  readonly lead?: string;
  readonly back?: { readonly href: Route; readonly label: string };
  readonly children?: ReactNode;
}) {
  return (
    <div className="bg-gaa-mist">
      <div className="mx-auto max-w-7xl px-4 py-10 lg:px-8 lg:py-16">
        {back ? (
          <Link
            className="text-gaa-navy focus-visible:ring-ring mb-3 inline-flex min-h-11 items-center rounded-sm text-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-2"
            href={back.href}
          >
            {back.label}
          </Link>
        ) : null}
        <h1 className="font-display text-gaa-navy max-w-4xl text-3xl leading-tight font-bold text-balance break-words sm:text-4xl lg:text-5xl">
          {title}
        </h1>
        {lead ? (
          <p className="text-gaa-ink mt-5 max-w-3xl text-lg leading-relaxed">
            {lead}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}
