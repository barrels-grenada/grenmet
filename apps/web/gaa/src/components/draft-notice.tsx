/** Above the header on the staging site only, so nobody takes a draft for the real website. */
export function DraftNotice() {
  return (
    <aside
      aria-label="Draft"
      className="bg-gaa-gold text-gaa-navy-ink px-5 py-2 text-center text-base font-bold"
    >
      Draft of the new website, for review only
    </aside>
  );
}
