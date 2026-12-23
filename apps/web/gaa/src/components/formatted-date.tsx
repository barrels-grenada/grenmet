const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** Renders an ISO date ("2025-02-14") as "14 February 2025". */
export function FormattedDate({ date }: { readonly date: string }) {
  return (
    <time dateTime={date}>
      {dateFormatter.format(new Date(`${date}T00:00:00Z`))}
    </time>
  );
}
