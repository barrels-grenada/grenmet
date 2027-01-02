export function Facts({
  rows,
}: {
  rows: { label: string; text: string; href?: string }[];
}) {
  return (
    <dl className="grid gap-x-8 gap-y-3 wrap-anywhere sm:grid-cols-2 lg:grid-cols-3">
      {rows.map(({ label, text, href }) => (
        <div key={label}>
          <dt className="text-muted-foreground text-sm print:text-inherit">
            {label}
          </dt>
          <dd className="font-medium">
            {href ? (
              <a
                className="inline-flex min-h-11 items-center underline underline-offset-2"
                href={href}
              >
                {text}
              </a>
            ) : (
              text
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
