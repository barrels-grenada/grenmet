/**
 * Heading-plus-body block used by the standing content pages. Sections stack
 * inside a page; the heading is optional so a page can open with plain prose.
 */
export function PageSection({
  children,
  heading,
  id,
}: {
  children: React.ReactNode;
  heading?: React.ReactNode;
  /** For links straight to this section. */
  id?: string;
}) {
  return (
    <section
      className="mb-6 scroll-mt-20 sm:mb-8 lg:mb-12 lg:scroll-mt-28"
      id={id}
    >
      {heading && (
        <h2 className="font-gm-heading text-gm-heading text-heading-base leading-heading-base sm:text-heading-md sm:leading-heading-md mb-2 font-bold text-balance sm:mb-3 lg:mb-4">
          {heading}
        </h2>
      )}
      {children}
    </section>
  );
}
