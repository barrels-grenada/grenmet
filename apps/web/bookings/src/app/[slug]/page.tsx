import { ContactStrip } from "@barrelsgd/bookings-web/components/business-contact";
import { PlainText } from "@barrelsgd/bookings-web/components/business-deposit";
import { PausedNotice } from "@barrelsgd/bookings-web/components/paused-notice";
import { timeZonePlace } from "@barrelsgd/bookings-web/lib/booking-format";
import { timeParam } from "@barrelsgd/bookings-web/lib/booking-link";
import { AccountMenu } from "@barrelsgd/ui/components/account-menu";
import { FunnelEvent } from "@barrelsgd/ui/components/funnel-event";
import { JsonLd } from "@barrelsgd/ui/components/json-ld";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { Metadata, Route } from "next";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { BookingLink } from "@/components/booking-link";
import { CoverPhoto } from "@/components/cover-photo";
import { GalleryStrip } from "@/components/gallery-strip";
import { ReportListingLink } from "@/components/report-listing-link";
import { StorefrontLogo } from "@/components/storefront-logo";
import { TrackedBookingFlow } from "@/components/tracked-booking-flow";
import { env } from "@/env";
import { getStorefront } from "@/lib/booking-api";
import { serviceIdFromQuery } from "@/lib/service-link";
import { signInPath, signUpHref } from "@/lib/sign-in-links";
import { loadVisitor } from "@/lib/signed-in-visitor";
import { isBusinessSlug } from "@/lib/slug";
import { brandStyle, safeCoverUrl, safeLogoUrl } from "@/lib/storefront-brand";
import { storefrontDayLinks } from "@/lib/storefront-day-link";
import { storefrontJsonLd } from "@/lib/storefront-jsonld";
import { businessTransitionStyle } from "@/lib/view-transition";
import {
  confirmEmailCode,
  confirmWaitlistCode,
  joinWaitlist,
  loadSlots,
  requestEmailCode,
  requestWaitlistCode,
  submitBooking,
} from "./actions";

// Read the live service list on every request, never at build.
export const dynamic = "force-dynamic";

interface BusinessPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

// Metadata and the page share one API call per request.
const loadStorefront = cache(async (slug: string) =>
  isBusinessSlug(slug) ? await getStorefront(slug) : null
);

/**
 * A released address answers with the business's current page for 90 days; its
 * `slug` is the new address, so send the visitor there.
 */
function redirectIfMoved(
  current: string,
  requested: string,
  query: Record<string, string | string[] | undefined>
): void {
  if (current === requested) {
    return;
  }
  // Never build a path from a value that is not a business slug.
  if (!isBusinessSlug(current)) {
    notFound();
  }
  // Temporary (307), not 308: the hold ends and the address can be reclaimed or
  // taken, so a browser or CDN must not remember where it led.
  redirect(movedPath(current, query) as Route);
}

/** `/<new slug>` with the query the visitor arrived with (`?service=`, `?day=`). */
function movedPath(
  slug: string,
  query: Record<string, string | string[] | undefined>
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) {
        search.append(key, item);
      }
    }
  }
  const text = search.toString();
  return text ? `/${slug}?${text}` : `/${slug}`;
}

export async function generateMetadata({
  params,
}: Pick<BusinessPageProps, "params">): Promise<Metadata> {
  const { slug } = await params;
  const storefront = await loadStorefront(slug);
  if (!storefront) {
    return { title: "Booking page not found", robots: { index: false } };
  }
  if (storefront.slug !== slug) {
    return { title: "Booking page moved", robots: { index: false } };
  }
  const name = storefront.display_name;
  const title = `Book at ${name}`;
  const description = `Book an appointment online with ${name}. Choose a service and a time.`;
  // The share preview: the cover photo, else the logo, else the app default.
  const cover = safeCoverUrl(storefront.cover_url);
  const image = cover ?? safeLogoUrl(storefront.logo_url);
  return {
    title,
    description,
    alternates: { canonical: `/${slug}` },
    openGraph: {
      title,
      description,
      url: `/${slug}`,
      type: "website",
      ...(image ? { images: [{ url: image, alt: name }] } : {}),
    },
    ...(image
      ? {
          twitter: {
            // A cover photo is wide enough for the large card; a logo is not.
            card: cover ? "summary_large_image" : "summary",
            title,
            description,
            images: [image],
          },
        }
      : {}),
    robots: { index: true, follow: true },
  };
}

export default async function BusinessBookingPage({
  params,
  searchParams,
}: BusinessPageProps) {
  const { slug } = await params;
  // `?service=<id>` preselects a service; anything malformed is ignored, and
  // the flow ignores an id the business does not offer.
  // `?day=` and `?time=` remember the day and time chosen with that service;
  // the flow checks them against the live times and clears any that are gone.
  const query = await searchParams;
  const initialServiceId = serviceIdFromQuery(query.service);
  // `?service=&date=` is the waitlist's email link; `?day=` is the flow's own.
  const { initialDay, initialOnTimes } = storefrontDayLinks(
    query,
    initialServiceId
  );
  const initialStartsAt = timeParam(query.time);
  const storefront = await loadStorefront(slug);
  if (!storefront) {
    notFound();
  }
  redirectIfMoved(storefront.slug, slug, query);
  // While the business is paused the API sends no services: say so calmly and
  // show its contact options instead of the form. Older payloads lack the field.
  const accepting = storefront.accepting_bookings !== false;
  const { providers, services } = storefront;
  // Older cached payloads may lack these fields: both fall back to the shared
  // tokens and no logo. The accent is checked for contrast before it is used.
  const logo = safeLogoUrl(storefront.logo_url);
  // The cover photo is a banner above the name. No safe cover: no banner.
  const cover = safeCoverUrl(storefront.cover_url);
  // What the business says about itself; older cached payloads lack the field.
  const about = storefront.about?.trim() || null;
  const transition = businessTransitionStyle(slug);
  // A signed-in person gets their own details prefilled and shortcuts from
  // their own earlier bookings here; a guest gets a blank form, the invitation
  // to create an account or sign in, and a quiet sign-in link.
  const visitor = await loadVisitor(slug);
  const accountInvite = visitor
    ? undefined
    : {
        href: signUpHref(env.AUTH_APP_URL, env.NEXT_PUBLIC_SITE_URL, slug),
      };

  return (
    <div
      className="booking space-y-10"
      style={brandStyle(storefront.brand_color)}
    >
      <FunnelEvent
        app="bookings"
        event="page_view"
        properties={{ organisation: slug, page: "business" }}
      />
      <JsonLd
        data={storefrontJsonLd(
          env.NEXT_PUBLIC_SITE_URL ?? "https://bookings.barrels.gd",
          storefront
        )}
      />
      {cover ? (
        <CoverPhoto
          className="relative aspect-[2/1] max-h-[220px] w-full rounded-2xl md:max-h-[280px]"
          eager
          src={cover}
        />
      ) : null}
      <header className="space-y-2">
        {visitor ? (
          <div className="flex justify-end">
            <AccountMenu
              accountUrl={env.ACCOUNT_APP_URL}
              signOut={{ href: visitor.signedIn.signOutAction }}
              user={{
                email: visitor.signedIn.email,
                name: visitor.signedIn.name || null,
              }}
            />
          </div>
        ) : null}
        {logo && <StorefrontLogo name={storefront.display_name} src={logo} />}
        <h1
          className={cn(
            transition ? "vt-biz" : undefined,
            "text-[clamp(1.75rem,5vw,2.5rem)] leading-[1.1] font-bold tracking-tight"
          )}
          style={transition}
        >
          {storefront.display_name}
        </h1>
        {accepting && (
          <p className="text-muted-foreground">
            Book an appointment online. Times are in{" "}
            {timeZonePlace(storefront.timezone)} time.
          </p>
        )}
        {accepting && accountInvite && (
          <p className="text-muted-foreground">
            Have a Barrels account?{" "}
            <a
              className="brand-link inline-flex min-h-11 items-center underline underline-offset-4"
              href={signInPath(slug)}
            >
              Sign in
            </a>{" "}
            to have your details filled in. You do not need one to book.
          </p>
        )}
        {accepting && <ContactStrip contact={storefront.contact} />}
        {accepting && services.length > 0 && (
          <p>
            <a className="btn btn-solid" href="#book-online">
              Book now
            </a>
          </p>
        )}
      </header>

      {!accepting && (
        <PausedNotice
          businessName={storefront.display_name}
          contact={storefront.contact}
        />
      )}

      {accepting && services.length === 0 && (
        <p className="text-muted-foreground">
          Online booking is not open for this business yet.
        </p>
      )}

      {/* What the business says about itself, as plain text with its line breaks
          kept: the same rendering as its payment instructions. */}
      {accepting && about && (
        <section aria-labelledby="about-title" className="space-y-3">
          <h2 className="text-lg font-semibold" id="about-title">
            About {storefront.display_name}
          </h2>
          <PlainText linkNote={null} text={about} />
        </section>
      )}

      {accepting && <GalleryStrip images={storefront.gallery ?? []} />}

      {accepting && providers.length > 0 && (
        <section aria-labelledby="providers-title" className="space-y-3">
          <h2 className="text-lg font-semibold" id="providers-title">
            Who you can book with
          </h2>
          <ul className="flex flex-wrap gap-2">
            {providers.map((provider) => (
              <li
                className="border-border rounded-full border px-3 py-1 text-sm"
                key={provider.id}
              >
                {provider.name}
              </li>
            ))}
          </ul>
        </section>
      )}

      {accepting && services.length > 0 && (
        <section
          aria-labelledby="book-title"
          className="scroll-mt-6 space-y-3"
          id="book-online"
          tabIndex={-1}
        >
          <h2 className="text-lg font-semibold" id="book-title">
            Book online
          </h2>
          <TrackedBookingFlow
            accountInvite={accountInvite}
            actions={{
              confirmEmailCode: confirmEmailCode.bind(null, slug),
              loadSlots: loadSlots.bind(null, slug),
              requestEmailCode: requestEmailCode.bind(null, slug),
              submitBooking: submitBooking.bind(null, slug),
            }}
            bookAgain={visitor?.bookAgain}
            initialDay={initialDay}
            initialOnTimes={initialOnTimes}
            initialServiceId={initialServiceId}
            initialStartsAt={initialStartsAt}
            ManageLink={BookingLink}
            managePath={`/${slug}/booking`}
            signedIn={visitor?.signedIn}
            slug={slug}
            storefront={storefront}
            studioName={storefront.display_name}
            turnstileSiteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
            waitlist={{
              confirmCode: confirmWaitlistCode.bind(null, slug),
              join: joinWaitlist.bind(null, slug),
              requestCode: requestWaitlistCode.bind(null, slug),
            }}
          />
        </section>
      )}

      <ReportListingLink slug={slug} />
    </div>
  );
}
