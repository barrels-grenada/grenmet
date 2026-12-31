import type { Route } from "next";
import Link from "next/link";
import type { ServiceRights } from "@/lib/service-rights";
import { SERVICES } from "./navigation";

/** The airport services of the signed-in person, on the first page. */
export function ServiceLinks({
  rights,
}: {
  /** Null when they could not be read: then it says so and offers no guess. */
  readonly rights: ServiceRights | null;
}) {
  if (rights === null) {
    return (
      <p role="alert">
        Could not load your airport services. Try again in a moment.
      </p>
    );
  }
  const services = SERVICES.filter(({ id }) => rights[id]);
  if (services.length === 0) return null;
  return (
    <section aria-labelledby="services-heading" className="space-y-3">
      <h1 className="text-2xl font-semibold" id="services-heading">
        Airport services
      </h1>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {services.map(({ about, id, link, title }) => (
          <li key={id}>
            <Link
              className="bg-card hover:bg-accent focus-visible:ring-ring flex min-h-20 items-start gap-3 rounded-lg border p-4 outline-none focus-visible:ring-2"
              href={link.url as Route}
            >
              <span aria-hidden="true" className="mt-0.5 [&_svg]:size-5">
                {link.icon}
              </span>
              <span>
                <span className="block font-semibold">{title}</span>
                <span className="text-muted-foreground block text-sm">
                  {about}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
