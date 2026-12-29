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
        title="Contact us"
      />
      <div className="mx-auto grid max-w-[80rem] gap-12 px-5 py-14 md:grid-cols-[17rem_1fr] lg:grid-cols-[21rem_1fr]">
        <div className="space-y-6">
          {CONTACT_ITEMS.map((item) => (
            <div className="flex gap-4" key={item.label}>
              <span className="bg-gaa-green h-fit rounded-[10px] p-3 text-white">
                <item.icon aria-hidden="true" className="size-6" />
              </span>
              <div>
                <p className="text-xl font-extrabold tracking-[-0.01em]">
                  {item.label}
                </p>
                {item.lines.map((line) =>
                  item.linkTo ? (
                    <a
                      className="flex min-h-11 items-center font-bold underline underline-offset-4"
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
        <div className="bg-gaa-mist -mx-5 px-5 py-9 sm:mx-0 sm:rounded-[14px] sm:p-10">
          <h2 className="text-sign font-extrabold">Send us a message</h2>
          <p className="text-gaa-muted mt-2 mb-8">
            We aim to respond within two working days.
          </p>
          <ContactForm />
        </div>
      </div>
    </>
  );
}
