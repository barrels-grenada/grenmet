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
    // The links of the section wait for the page: below the loading screen they jumped
    // up when a short page arrived (layout shift 0.16 on a desktop, /alerts/bulletins).
    <div className="ui-column min-h-svh pb-8 sm:pb-12 print:min-h-0 has-data-page-loading:[&>nav:last-child]:hidden">
      <SiteBreadcrumbs />
      <PageTransition>{children}</PageTransition>
      <MoreInSection />
    </div>
  );
}
