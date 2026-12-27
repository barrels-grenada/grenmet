import type { Metadata, Route } from "next";
import Link from "next/link";
import { FlightsPageContent } from "@/components/flights-page-content";

export const metadata: Metadata = {
  title: "Flight Information",
  description:
    "Arrivals and departures for Maurice Bishop International Airport (GND) and Herbert A. Blaize Airport, Carriacou (CRU).",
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
      <div className="mx-auto max-w-5xl px-4 pt-10 pb-12 lg:px-8">
        <nav
          aria-label="Related travel information"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
        >
          {HELP_LINKS.map((link) => (
            <Link
              className="border-gaa-rule text-gaa-navy hover:border-gaa-sea/40 hover:bg-gaa-mist flex min-h-11 items-center justify-center rounded-xl border px-4 py-3 text-center text-sm font-medium transition-colors"
              href={link.href as Route}
              key={link.href}
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </>
  );
}
