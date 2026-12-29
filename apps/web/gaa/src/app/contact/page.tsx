import { PageHeader } from "@/components/page-header";
import { SplitSection } from "@/components/split-section";
import { pageMetadata } from "@/lib/metadata";
import { AIRPORT_SITE_URL, CONTACT, telHref } from "@/lib/site";

const title = "Contact";
const lead = "Reach the Authority’s head office by phone, email or post.";
const LINK =
  "text-gaa-navy inline-flex min-h-11 items-center rounded-sm font-display text-2xl font-extrabold tracking-[-0.03em] break-words decoration-2 underline underline-offset-[5px]";
const LABEL = "text-gaa-muted";

export const metadata = pageMetadata({
  title,
  description:
    "Phone numbers, email addresses and the postal address of the Grenada Airports Authority.",
  path: "/contact",
});

export default function ContactPage() {
  return (
    <>
      <PageHeader lead={lead} title={title} />
      <SplitSection title="Head office">
        <dl className="grid gap-x-10 gap-y-8 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
          <div>
            <dt className={LABEL}>Phone</dt>
            {CONTACT.phones.map((phone) => (
              <dd key={phone}>
                <a className={LINK} href={telHref(phone)}>
                  {phone}
                </a>
              </dd>
            ))}
          </div>
          <div>
            <dt className={LABEL}>Email</dt>
            <dd>
              <a className={LINK} href={`mailto:${CONTACT.email}`}>
                {CONTACT.email}
              </a>
            </dd>
          </div>
          <div>
            <dt className={LABEL}>Address</dt>
            <dd className="mt-2 text-lg leading-relaxed">
              {CONTACT.address.map((line) => (
                <span className="block" key={line}>
                  {line}
                </span>
              ))}
            </dd>
          </div>
          <div>
            <dt className={LABEL}>Fax</dt>
            <dd className="mt-2 text-lg">{CONTACT.fax}</dd>
          </div>
        </dl>
      </SplitSection>
      <div className="border-gaa-rule border-t">
        <SplitSection title="Media and filming">
          <p className="max-w-prose leading-relaxed">
            Business Development and Corporate Communications Department
          </p>
          <a className={LINK} href={`mailto:${CONTACT.communicationsEmail}`}>
            {CONTACT.communicationsEmail}
          </a>
        </SplitSection>
      </div>
      <div className="border-gaa-rule border-t">
        <SplitSection title="Passengers">
          <p className="max-w-prose leading-relaxed">
            For flights, lost property, parking and other questions about a
            journey, use the airport website.
          </p>
          <a className={LINK} href={`${AIRPORT_SITE_URL}/contact`}>
            Contact the airport
          </a>
        </SplitSection>
      </div>
    </>
  );
}
