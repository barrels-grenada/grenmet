import { ArrowRight } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";

/** One line of a directory sign: where it goes, what is there and an arrow. */
export function PageCard({
  href,
  title,
  dek,
  meta,
  heading: Heading = "h3",
}: {
  href: string;
  title: string;
  dek: string;
  meta?: string;
  /** h2 where the cards sit directly under the page title. */
  heading?: "h2" | "h3";
}) {
  return (
    <Link
      className="group border-gaa-ink flex items-start justify-between gap-5 border-t-[3px] pt-5 pb-8"
      href={href as Route}
    >
      <div className="min-w-0">
        {meta ? (
          <p className="text-gaa-muted mb-1.5 font-bold">{meta}</p>
        ) : null}
        <Heading className="text-[1.625rem] leading-[1.1] font-extrabold tracking-[-0.02em] decoration-[3px] underline-offset-[5px] group-hover:underline">
          {title}
        </Heading>
        <p className="text-gaa-muted mt-2.5 line-clamp-3">{dek}</p>
      </div>
      <span className="bg-gaa-green group-hover:bg-gaa-yellow group-hover:text-gaa-ink inline-flex size-12 shrink-0 items-center justify-center rounded-[10px] text-white transition-colors">
        <ArrowRight aria-hidden="true" className="size-6" strokeWidth={2.75} />
      </span>
    </Link>
  );
}
