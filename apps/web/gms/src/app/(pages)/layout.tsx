import { MoreInSection } from "@/components/more-in-section";
import { PageTransition } from "@/components/page-transition";
import { SiteBreadcrumbs } from "@/components/site-breadcrumbs";

/**
 * Container for the standing content pages — everything outside the dated
 * weather surface, which keeps its own hero-and-alerts layout.
 */
export default function PagesLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // Responsive container — intentional layout exception, not a spacing token
    // Same gutters as the masthead so the page aligns with the logo. At least one
    // screen tall, like the loading screen: the footer is below the fold before and
    // after a short page arrives, so it never jumps into view (layout shift 0.13 on
    // a desktop, /weather/conditions). Not on paper, where it would add a sheet.
    <div className="mx-auto min-h-svh max-w-6xl px-4 pb-8 sm:px-6 sm:pb-12 xl:px-8 print:min-h-0">
      <SiteBreadcrumbs />
      <PageTransition>{children}</PageTransition>
      <MoreInSection />
    </div>
  );
}
