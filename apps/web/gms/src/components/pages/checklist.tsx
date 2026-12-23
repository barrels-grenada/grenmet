/** Ordered preparedness steps or an unordered kit list. */
export function Checklist({
  items,
  ordered = false,
}: {
  items: readonly string[];
  ordered?: boolean;
}) {
  const className = "flex flex-col gap-2";
  const content = items.map((item, index) => (
    <li
      className="text-body-base text-gm-text-secondary leading-body-base flex gap-2"
      key={item}
    >
      {/* The number is read out; the dot is decoration. */}
      <span
        aria-hidden={ordered ? undefined : true}
        className="text-gm-blue-ink tabular-nums"
      >
        {ordered ? `${index + 1}.` : "•"}
      </span>
      <span>{item}</span>
    </li>
  ));

  return ordered ? (
    <ol className={className}>{content}</ol>
  ) : (
    <ul className={className}>{content}</ul>
  );
}
