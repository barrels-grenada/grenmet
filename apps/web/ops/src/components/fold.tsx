/** The form inside a fold. */
export const CARD = "bg-card mt-3 space-y-4 rounded-md border p-4";

/** A step that opens its form only when it is needed. */
export function Fold({
  children,
  title,
}: Readonly<{ children: React.ReactNode; title: string }>) {
  return (
    <details>
      <summary className="hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4">
        {title}
      </summary>
      {children}
    </details>
  );
}
