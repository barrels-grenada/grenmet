import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

/** The blue field that opens every page below the home page. */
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
    <div className="on-dark bg-gaa-blue rounded-br-[5.625rem] text-white lg:rounded-br-[10rem]">
      <div className="mx-auto max-w-[85rem] px-5 pt-8 pb-14 lg:pt-14 lg:pb-24">
        {back ? (
          <Link
            className="mb-4 inline-flex min-h-11 items-center font-bold underline decoration-2 underline-offset-[5px]"
            href={back.href}
          >
            {back.label}
          </Link>
        ) : null}
        <h1 className="font-display text-title max-w-[16ch] font-extrabold break-words">
          {title}
        </h1>
        {lead ? (
          <p className="mt-6 max-w-[52ch] text-lg leading-relaxed lg:text-xl">
            {lead}
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}
