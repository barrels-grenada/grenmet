import { ArrowRight } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { FlightsPageContent } from "@/components/flights-page-content";

export const metadata: Metadata = {
  title: "Flight Information",
  description:
    "Where to check arrivals and departures at Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport, Carriacou (CRU).",
};

const HELP_LINKS = [
  { label: "Check-in procedures", href: "/travel/check-in-procedures" },
  { label: "Baggage policies", href: "/travel/baggage-policies" },
  { label: "Airlines serving Grenada", href: "/travel/airlines-serving" },
  { label: "Getting to the airport", href: "/travel/ground-transportation" },
];

export default function FlightsPage() {
  return (
    <>
      <FlightsPageContent />
      <nav
        aria-label="Related travel information"
        className="mx-auto max-w-[80rem] px-5 pt-12"
      >
        <ul className="border-gaa-ink grid gap-x-12 border-t-[3px] sm:grid-cols-2">
          {HELP_LINKS.map((link) => (
            <li className="border-gaa-rule border-b-2" key={link.href}>
              <Link
                className="flex min-h-14 items-center justify-between gap-3 pt-0.5 text-lg font-bold underline-offset-[5px] hover:underline"
                href={link.href as Route}
              >
                {link.label}
                <ArrowRight
                  aria-hidden="true"
                  className="text-gaa-green size-5 shrink-0"
                  strokeWidth={2.75}
                />
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
