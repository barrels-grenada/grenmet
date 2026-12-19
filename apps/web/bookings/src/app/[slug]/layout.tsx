import "../page-transitions.css";
import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import {
  BARRELS_SUPPORT_EMAIL,
  BARRELS_SUPPORT_HREF,
} from "@barrelsgd/ui/lib/support";
import { BookingsHeader } from "@/components/bookings-header";

export default async function BusinessLayout({
  children,
  params,
}: Readonly<{
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}>) {
  const { slug } = await params;
  return (
    <div className="flex min-h-screen flex-col">
      <BookingsHeader
        className="border-border border-b"
        returnTo={`/${slug}`}
      />
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col px-4 sm:px-6">
        <main className="flex-1 py-10" id="main-content">
          {children}
        </main>
        <footer className="border-border text-muted-foreground flex flex-col gap-1 border-t py-6 text-sm">
          <span>Booking by Barrels</span>
          <span>
            Problems with the booking service itself? Email Barrels Grenada
            support at{" "}
            {/* 44 px tall hit area; the negative margin keeps the line where it was. */}
            <a
              className="text-foreground -my-3 inline-block py-3 underline underline-offset-4"
              href={BARRELS_SUPPORT_HREF}
            >
              {BARRELS_SUPPORT_EMAIL}
            </a>
            .
          </span>
          <span>
            {/* Legal pages live on the Barrels site, not on this app. */}
            <a
              className="text-foreground -my-3 inline-block py-3 underline underline-offset-4"
              href="https://barrels.gd/terms"
            >
              Terms of service
            </a>
            {" · "}
            <a
              className="text-foreground -my-3 inline-block py-3 underline underline-offset-4"
              href="https://barrels.gd/privacy"
            >
              Privacy policy
            </a>
            {" · "}
            {/* Hosted by Better Stack (docs/operations/status-page.md). */}
            <a
              className="text-foreground -my-3 inline-block py-3 underline underline-offset-4"
              href="https://status.barrels.gd"
            >
              Service status
            </a>
            {" · "}
            <PrivacyChoicesButton className="text-foreground -my-3 inline-block cursor-pointer py-3 underline underline-offset-4" />
          </span>
        </footer>
      </div>
    </div>
  );
}
