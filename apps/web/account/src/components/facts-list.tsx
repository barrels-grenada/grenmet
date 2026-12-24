/** A heading and a plain list under it, in a labelled region (delete and download pages). */
export function FactsList({
  heading,
  items,
}: {
  readonly heading: string;
  readonly items: readonly string[];
}) {
  return (
    <section aria-label={heading} className="space-y-2">
      <h2 className="text-foreground text-base font-semibold">{heading}</h2>
      <ul className="text-muted-foreground list-disc space-y-1.5 pl-5 text-sm leading-6">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
