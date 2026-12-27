import type { LucideIcon } from "lucide-react";
import { Mail, MapPin, Phone, Printer } from "lucide-react";
import type { Metadata } from "next";
import { ContactForm } from "@/components/contact-form";
import { SectionHero } from "@/components/section-hero";

export const metadata: Metadata = {
  title: "Contact Us",
  description:
    "Get in touch with the Grenada Airports Authority — phone, email, and office locations at MBIA and Herbert A. Blaize Airport.",
};

interface ContactItem {
  icon: LucideIcon;
  label: string;
  lines: string[];
  /** Makes each line a link: a number to call or an address to write to. */
  linkTo?: (line: string) => string;
}

const NOT_DIAL = /[^+\d]/gu;

function telHref(phone: string): string {
  return `tel:${phone.replaceAll(NOT_DIAL, "")}`;
}

const CONTACT_ITEMS: ContactItem[] = [
  {
    icon: MapPin,
    label: "Head office",
    lines: [
      "Grenada Airports Authority",
      "Maurice Bishop International Airport",
      "Point Salines, St. George's, Grenada",
    ],
  },
  {
    icon: Phone,
    label: "Phone",
    lines: ["+1 (473) 444-4555", "+1 (473) 444-4155", "+1 (473) 444-4101"],
    linkTo: telHref,
  },
  {
    icon: Printer,
    label: "Fax",
    lines: ["+1 (473) 444-4838"],
  },
  {
    icon: Mail,
    label: "Email",
    lines: ["gaa@gaa.gd"],
    linkTo: (address: string) => `mailto:${address}`,
  },
];

export default function ContactPage() {
  return (
    <>
      <SectionHero
        dek="Questions about flights, services or doing business with our airports? We're here to help."
        eyebrow="Grenada Airports Authority"
        title="Contact us"
      />
      <div className="mx-auto grid max-w-7xl gap-12 px-4 py-14 lg:grid-cols-[340px_1fr] lg:px-8">
        <div className="space-y-6">
          {CONTACT_ITEMS.map((item) => (
            <div className="flex gap-4" key={item.label}>
              <span className="bg-gaa-mist text-gaa-navy h-fit rounded-xl p-3">
                <item.icon aria-hidden="true" className="size-5" />
              </span>
              <div>
                <p className="font-display text-gaa-navy font-semibold">
                  {item.label}
                </p>
                {item.lines.map((line) =>
                  item.linkTo ? (
                    <a
                      className="text-gaa-navy flex min-h-11 items-center underline underline-offset-4"
                      href={item.linkTo(line)}
                      key={line}
                    >
                      {line}
                    </a>
                  ) : (
                    <p className="text-gaa-muted leading-relaxed" key={line}>
                      {line}
                    </p>
                  )
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="border-gaa-rule rounded-3xl border bg-white p-6 sm:p-10">
          <h2 className="font-display text-gaa-navy text-2xl font-bold">
            Send us a message
          </h2>
          <p className="text-gaa-muted mt-2 mb-8 text-sm">
            We aim to respond within two working days.
          </p>
          <ContactForm />
        </div>
      </div>
    </>
  );
}
